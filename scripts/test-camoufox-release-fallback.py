from pathlib import Path
import runpy
from types import SimpleNamespace
import unittest
from unittest.mock import Mock


fallback = runpy.run_path(str(Path(__file__).resolve().parents[1] / "electron" / "camoufox-release-fallback.py"))
tag = "v158.0.1-beta.41"
api_path = f"repos/daijro/camoufox/releases/tags/{tag}"
page_url = f"https://github.com/daijro/camoufox/releases/expanded_assets/{tag}"
archive = "camoufox-158.0.1-beta.41-win.x86_64.zip"
digest = "sha256:" + "1" * 64


def row(name, sha=digest):
    return (f'<a href="/daijro/camoufox/releases/download/{tag}/{name}">file</a>'
            f'<clipboard-copy aria-label="Copy to clipboard digest for {name}" value="{sha}"></clipboard-copy>')


def repo_row(repo, name, sha=digest):
    return (f'<a href="/{repo}/releases/download/{tag}/{name}">file</a>'
            f'<clipboard-copy aria-label="Copy to clipboard digest for {name}" value="{sha}"></clipboard-copy>')


class HTTPError(Exception):
    def __init__(self, status, headers):
        self.response = SimpleNamespace(status_code=status, headers=headers, text="")


def package(status=None, headers=None, html=None, repo="daijro/camoufox", final_url=None):
    api = Mock(return_value={"api": True}, side_effect=HTTPError(status, headers or {}) if status else None)
    http = SimpleNamespace(HTTPError=HTTPError, RequestException=Exception, get=Mock())
    http.get.return_value.text = row(archive) + row("manifest.json") if html is None else html
    http.get.return_value.url = final_url or f"https://github.com/{repo}/releases/expanded_assets/{tag}"
    pkg = SimpleNamespace(requests=http, github_api=api)
    fallback["enable_release_fallback"](pkg)
    return pkg


class ReleaseFallback(unittest.TestCase):
    def test_tagged_release_with_limit(self):
        for status, headers in [(403, {"X-RateLimit-Remaining": "0"}), (429, {})]:
            pkg = package(status, headers)
            assets = pkg.github_api(api_path)["assets"]
            self.assertEqual([asset["name"] for asset in assets], [archive, "manifest.json"])
            self.assertEqual(assets[0]["digest"], digest)
            self.assertEqual(assets[0]["browser_download_url"], f"https://github.com/daijro/camoufox/releases/download/{tag}/{archive}")
            self.assertEqual(pkg.requests.get.call_args.args, (page_url,))

    def test_camoucat_and_camoufox_release_pages_and_redirects_are_scoped(self):
        for repo in ("daijro/camoucat", "daijro/camoufox"):
            api = f"repos/{repo}/releases/tags/{tag}"
            url = f"https://github.com/{repo}/releases/expanded_assets/{tag}"
            pkg = package(429, repo=repo,
                          html=repo_row(repo, archive) + repo_row(repo, "manifest.json"),
                          final_url=url)
            assets = pkg.github_api(api)["assets"]
            self.assertEqual([asset["name"] for asset in assets], [archive, "manifest.json"])
            self.assertEqual(pkg.requests.get.call_args.args, (url,))

        # GitHub's observed rename redirect stays within the two official repos.
        pkg = package(429, repo="daijro/camoucat")
        final_url = f"https://github.com/daijro/camoufox/releases/expanded_assets/{tag}"
        final = SimpleNamespace(status_code=200, headers={}, url=final_url,
                                text=repo_row("daijro/camoufox", archive) +
                                     repo_row("daijro/camoufox", "manifest.json"),
                                raise_for_status=Mock())
        redirect = SimpleNamespace(status_code=302,
                                   headers={"Location": final_url},
                                   raise_for_status=Mock())
        pkg.requests.get.side_effect = [redirect, final]
        assets = pkg.github_api(f"repos/daijro/camoucat/releases/tags/{tag}")["assets"]
        self.assertEqual([asset["name"] for asset in assets], [archive, "manifest.json"])
        self.assertEqual(pkg.requests.get.call_count, 2)
        self.assertEqual(pkg.requests.get.call_args.kwargs["allow_redirects"], False)

        pkg = package(429, repo="daijro/camoucat")
        external = SimpleNamespace(status_code=302,
                                   headers={"Location": f"https://untrusted.example/daijro/camoucat/releases/expanded_assets/{tag}"},
                                   raise_for_status=Mock())
        pkg.requests.get.side_effect = [external]
        with self.assertRaisesRegex(Exception, "official release"):
            pkg.github_api(f"repos/daijro/camoucat/releases/tags/{tag}")
        self.assertEqual(pkg.requests.get.call_count, 1)

    def test_normal_api_and_unrelated_errors(self):
        pkg = package()
        self.assertEqual(pkg.github_api(api_path), {"api": True})
        pkg.requests.get.assert_not_called()
        for status, path in [(403, api_path), (404, api_path), (500, api_path), (429, "repos/other/browser/releases/tags/" + tag)]:
            pkg = package(status)
            with self.assertRaises(HTTPError):
                pkg.github_api(path)
            pkg.requests.get.assert_not_called()

    def test_incomplete_or_mismatched_checksums_and_missing_manifest(self):
        for html in [row(archive), row(archive, "bad") + row("manifest.json"),
                     row("manifest.json") + row(archive).replace(f"digest for {archive}", "digest for other.zip")]:
            with self.assertRaisesRegex(Exception, "Could not verify"):
                package(429, html=html).github_api(api_path)


if __name__ == "__main__":
    unittest.main()
