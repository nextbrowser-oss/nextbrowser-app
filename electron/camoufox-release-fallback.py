"""Recover a paired Camoufox release from GitHub's public asset page on API throttling."""
import re
from html.parser import HTMLParser
from urllib.parse import urljoin, urlparse


class ReleaseAssets(HTMLParser):
    def __init__(self, tag, repo):
        super().__init__()
        self.prefix = f"/{repo}/releases/download/{tag}/"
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
            match = re.fullmatch(
                r"repos/(daijro/(?:camoucat|camoufox))/releases/tags/(v[0-9][A-Za-z0-9_.-]*)",
                path,
            )
            if response is None or not match:
                raise
            limited = response.status_code == 429 or (response.status_code == 403 and (
                response.headers.get("X-RateLimit-Remaining") == "0" or
                "rate limit" in (str(error) + response.text).lower() or "Retry-After" in response.headers))
            if not limited:
                raise
            repo, tag = match.groups()
            try:
                page_url = f"https://github.com/{repo}/releases/expanded_assets/{tag}"
                current = page_url
                page = None
                redirected = None
                for _ in range(4):
                    parsed = urlparse(current)
                    redirected = re.fullmatch(
                        r"/(daijro/(?:camoucat|camoufox))/releases/expanded_assets/"
                        + re.escape(tag),
                        parsed.path,
                    )
                    if parsed.scheme != "https" or parsed.netloc.lower() != "github.com" or not redirected:
                        raise ValueError("The Camoufox release page redirected outside the official release.")
                    page = pkgman.requests.get(
                        current, timeout=20, headers={"Accept-Language": "en"}, allow_redirects=False
                    )
                    status = getattr(page, "status_code", 200)
                    if status not in (301, 302, 303, 307, 308):
                        page.raise_for_status()
                        final = urlparse(getattr(page, "url", current))
                        if (final.scheme != "https" or final.netloc.lower() != "github.com" or
                                not re.fullmatch(
                                    r"/(daijro/(?:camoucat|camoufox))/releases/expanded_assets/"
                                    + re.escape(tag), final.path)):
                            raise ValueError("The Camoufox release page redirected outside the official release.")
                        redirected = re.fullmatch(
                            r"/(daijro/(?:camoucat|camoufox))/releases/expanded_assets/"
                            + re.escape(tag),
                            final.path,
                        )
                        break
                    location = page.headers.get("Location") or page.headers.get("location")
                    if not location:
                        raise ValueError("The Camoufox release redirect had no target.")
                    current = urljoin(current, location)
                else:
                    raise ValueError("Too many Camoufox release redirects.")
                parser = ReleaseAssets(tag, redirected[1])
                parser.feed(page.text)
                parser.close()
                return parser.release()
            except (pkgman.requests.RequestException, ValueError) as fallback_error:
                raise pkgman.requests.RequestException(
                    f"GitHub API rate limit exceeded. Camoufox release metadata unavailable: {fallback_error}"
                ) from fallback_error

    pkgman.github_api = github_api
