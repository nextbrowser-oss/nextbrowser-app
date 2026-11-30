"""Recover a paired Camoufox release from GitHub's public asset page on API throttling."""
import re
from html.parser import HTMLParser


class ReleaseAssets(HTMLParser):
    def __init__(self, tag):
        super().__init__()
        self.prefix = f"/daijro/camoufox/releases/download/{tag}/"
        self.links = {}
        self.digests = {}

    def handle_starttag(self, element, attributes):
        attrs = dict(attributes)
        if element == "a":
            href = attrs.get("href") or ""
            if href.startswith(self.prefix):
                name = href[len(self.prefix):]
                if re.fullmatch(r"[A-Za-z0-9_.-]+", name):
                    self.links[name] = "https://github.com" + href
        elif element == "clipboard-copy":
            label = attrs.get("aria-label") or ""
            prefix = "Copy to clipboard digest for "
            digest = attrs.get("value") or ""
            if label.startswith(prefix) and re.fullmatch(r"sha256:[a-f0-9]{64}", digest):
                self.digests[label[len(prefix):]] = digest

    def release(self):
        files = {name: url for name, url in self.links.items()
                 if name == "manifest.json" or name.endswith(".zip")}
        if ("manifest.json" not in files or len(files) < 2 or
                any(name not in self.digests for name in files)):
            raise ValueError("Could not verify the Camoufox release asset list.")
        return {"assets": [{"name": name, "browser_download_url": url, "digest": self.digests[name]}
                           for name, url in files.items()]}


def enable_release_fallback(pkgman):
    original_api = getattr(pkgman, "github_api", None)
    if original_api is None:
        return

    def github_api(path, *args, **kwargs):
        try:
            return original_api(path, *args, **kwargs)
        except pkgman.requests.HTTPError as error:
            response = error.response
            match = re.fullmatch(r"repos/daijro/camoufox/releases/tags/(v[0-9][A-Za-z0-9_.-]*)", path)
            if response is None or not match:
                raise
            limited = response.status_code == 429 or (response.status_code == 403 and (
                response.headers.get("X-RateLimit-Remaining") == "0" or
                "rate limit" in (str(error) + response.text).lower() or "Retry-After" in response.headers))
            if not limited:
                raise
            tag = match[1]
            try:
                page = pkgman.requests.get(f"https://github.com/daijro/camoufox/releases/expanded_assets/{tag}",
                                           timeout=20, headers={"Accept-Language": "en"})
                page.raise_for_status()
                parser = ReleaseAssets(tag)
                parser.feed(page.text)
                parser.close()
                return parser.release()
            except (pkgman.requests.RequestException, ValueError) as fallback_error:
                raise pkgman.requests.RequestException(
                    f"GitHub API rate limit exceeded. Camoufox release metadata unavailable: {fallback_error}"
                ) from fallback_error

    pkgman.github_api = github_api
