"""FotMob refusal handling audit; every request is mocked, no network, no data written.

Since 2026-12-02 FotMob answers its /api/data endpoints with HTTP 401. fetch_fotmob.py then reads
the same data from the public pages' embedded JSON. These checks pin that behaviour down:
a refusal is detected once (not retried per request), pages map to the right addresses, a missing
page (404) is still a real answer, a dead source fails fast, and only uncached matches are fetched.

Run: .venv/bin/python analysis/fotmob_fallback_audit.py
"""
import contextlib
import gzip
import io
import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import fetch_fotmob as fm  # noqa: E402


def page(props):
    return ('<html><script id="__NEXT_DATA__" type="application/json">'
            + json.dumps({'props': {'pageProps': props}}) + '</script></html>').encode()


LEAGUE = {'details': {'selectedSeason': '2026/2027'}, 'allAvailableSeasons': ['2026/2027'],
          'fixtures': {'allMatches': []}, 'ssr': True, 'appFallback': {'x': 1}, 'fetchingLeagueData': False}
MATCH = {'general': {'matchId': '42'}, 'header': {}}


class Site:
    """A stand-in for urlopen: the API refuses, pages answer, everything is counted."""

    def __init__(self, api_status=401, pages=None, page_status=None):
        self.api_status, self.page_status = api_status, page_status
        self.pages = pages or {}
        self.calls = []
        self.lock = threading.Lock()

    def __call__(self, request, timeout=None):
        url = request.full_url
        with self.lock:
            self.calls.append(url)
        if '/api/data/' in url:
            if self.api_status == 200:
                return Body(json.dumps({'general': {'matchId': '1'}}).encode())
            raise HTTPError(url, self.api_status, 'refused', {}, None)
        if self.page_status:
            raise HTTPError(url, self.page_status, 'refused', {}, None)
        for fragment, content in self.pages.items():
            if fragment in url:
                return Body(content)
        raise HTTPError(url, 404, 'not found', {}, None)


class Body:
    def __init__(self, data):
        self.data = data

    def read(self):
        return self.data

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


class FallbackChecks(unittest.TestCase):
    def setUp(self):
        fm._API_REFUSED = False
        fm._BASE_LEAGUE.clear()
        for target in ('time.sleep',):
            patcher = patch(target)
            patcher.start()
            self.addCleanup(patcher.stop)

    def run_fetch(self, site, urls):
        out = io.StringIO()
        with patch.object(fm, 'urlopen', site), contextlib.redirect_stdout(out):
            results = [fm.fetch_json(u) for u in urls]
        return results, out.getvalue()

    def test_page_addresses(self):
        self.assertEqual(fm.public_page_url(f'{fm.BASE_URL}/api/data/leagues?id=47'), f'{fm.BASE_URL}/leagues/47')
        self.assertEqual(fm.public_page_url(f'{fm.BASE_URL}/api/data/leagues?id=47&season=2026%2F2027'),
                         f'{fm.BASE_URL}/leagues/47?season=2026%2F2027')
        self.assertEqual(fm.public_page_url(f'{fm.BASE_URL}/api/data/matchDetails?matchId=4813530'), f'{fm.BASE_URL}/match/4813530')
        self.assertIsNone(fm.public_page_url(f'{fm.BASE_URL}/api/data/other?id=1'))
        self.assertIsNone(fm.public_page_url(f'{fm.BASE_URL}/api/data/matchDetails?matchId=../x'))

    def test_refusal_is_detected_once_and_answered_from_the_page(self):
        site = Site(pages={'/leagues/47': page(LEAGUE), '/match/42': page(MATCH)})
        (league, match, again), out = self.run_fetch(site, [f'{fm.BASE_URL}/api/data/leagues?id=47',
                                                            f'{fm.BASE_URL}/api/data/matchDetails?matchId=42',
                                                            f'{fm.BASE_URL}/api/data/leagues?id=47'])
        api = [u for u in site.calls if '/api/data/' in u]
        self.assertEqual(len(api), 1, 'one refused API request, not one per call (and no retries of a refusal)')
        self.assertEqual(out.count('note:'), 1)
        self.assertEqual(league['_via'], f'{fm.BASE_URL}/leagues/47')
        self.assertEqual(match['general']['matchId'], '42')
        for furniture in fm._PAGE_ONLY_KEYS:
            self.assertNotIn(furniture, league)
        self.assertEqual(again['details']['selectedSeason'], '2026/2027')

    def test_a_working_api_is_never_bypassed(self):
        site = Site(api_status=200)
        (data,), out = self.run_fetch(site, [f'{fm.BASE_URL}/api/data/matchDetails?matchId=1'])
        self.assertEqual(len(site.calls), 1)
        self.assertNotIn('_via', data)
        self.assertEqual(out, '')

    def test_a_missing_match_is_still_a_real_answer(self):
        site = Site(api_status=404)
        with patch.object(fm, 'urlopen', site), self.assertRaises(HTTPError) as caught:
            fm.fetch_json(f'{fm.BASE_URL}/api/data/matchDetails?matchId=9')
        self.assertEqual(caught.exception.code, 404)
        self.assertFalse(fm._API_REFUSED)
        self.assertEqual(len(site.calls), 1, 'a 404 is not retried and does not fall back')

    def test_a_missing_page_after_a_refusal_is_a_404(self):
        site = Site(pages={})
        with patch.object(fm, 'urlopen', site), contextlib.redirect_stdout(io.StringIO()), self.assertRaises(HTTPError) as caught:
            fm.fetch_json(f'{fm.BASE_URL}/api/data/matchDetails?matchId=9')
        self.assertEqual(caught.exception.code, 404)

    def test_dead_or_refusing_pages_fail_fast(self):
        site = Site(page_status=403)
        with patch.object(fm, 'urlopen', site), contextlib.redirect_stdout(io.StringIO()), self.assertRaises(RuntimeError) as caught:
            fm.fetch_json(f'{fm.BASE_URL}/api/data/leagues?id=47')
        self.assertIn('refused the public page', str(caught.exception))
        self.assertEqual(len([u for u in site.calls if '/leagues/' in u and '/api/' not in u]), 1, 'a refusal is not retried')

    def test_a_page_without_data_is_rejected_not_stored(self):
        site = Site(pages={'/leagues/47': b'<html>maintenance</html>'})
        with patch.object(fm, 'urlopen', site), contextlib.redirect_stdout(io.StringIO()), self.assertRaises(RuntimeError):
            fm.fetch_json(f'{fm.BASE_URL}/api/data/leagues?id=47')
        site = Site(pages={'/leagues/47': page({'unrelated': True})})
        fm._API_REFUSED = False
        with patch.object(fm, 'urlopen', site), contextlib.redirect_stdout(io.StringIO()), self.assertRaises(RuntimeError):
            fm.fetch_json(f'{fm.BASE_URL}/api/data/leagues?id=47')

    def test_only_uncached_matches_are_fetched_and_errors_come_back_in_order(self):
        with tempfile.TemporaryDirectory() as tmp:
            cache = Path(tmp)
            (cache / '1.json.gz').write_bytes(gzip.compress(b'{"general":{}}'))
            fetched = []

            def fake(url, throttle=True):
                match = url.rsplit('=', 1)[1]
                fetched.append(match)
                if match == '3':
                    raise RuntimeError('INJECTED failure for 3')
                return {'general': {'matchId': match}}
            with patch.object(fm, 'CACHE_DIR', cache), patch.object(fm, 'fetch_json', fake):
                got = fm.prefetch_details(['1', '2', '3', '4'])
                self.assertEqual(sorted(fetched), ['2', '3', '4'], 'the cached match is not fetched')
                self.assertEqual(sorted(got), ['2', '3', '4'])
                self.assertIsInstance(got['3'], RuntimeError)
                self.assertEqual(got['4']['general']['matchId'], '4')
                fetched.clear()
                fm.prefetch_details(['1', '2'], refresh=True)
                self.assertEqual(sorted(fetched), ['1', '2'], 'a forced refresh fetches everything')
                with self.assertRaisesRegex(RuntimeError, 'INJECTED failure for 3'):
                    fm.fetch_match_detail('3', fetched=got['3'])

    def test_a_dead_source_stops_after_two_competitions(self):
        attempted = []

        def down(name, *unused):
            attempted.append(name)
            raise RuntimeError('source down')
        out = io.StringIO()
        with patch.object(fm, 'list_fixtures', down), patch.object(fm, 'write_competition_csvs') as writer, \
                patch.object(fm, 'fetch_match_detail') as detail, contextlib.redirect_stdout(out):
            status = fm.main(['--season', '2026'])
        self.assertEqual(status, 1)
        self.assertEqual(len(attempted), 2, 'the first two competitions are tried, the rest are skipped')
        self.assertIn('not attempted', out.getvalue())
        self.assertFalse(writer.called or detail.called, 'nothing is written or fetched after a failed enumeration')


if __name__ == '__main__':
    unittest.main(verbosity=1)
