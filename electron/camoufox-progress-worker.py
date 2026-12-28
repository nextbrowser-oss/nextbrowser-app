"""Progress-aware, cache-preserving wrapper around Camoufox's own installers."""

import importlib
import inspect
import json
import os
import runpy
import sys
import time
from pathlib import Path


cancel_file = os.environ.get("NEXTBROWSER_CAMOUFOX_CANCEL_FILE")


def check_cancelled():
    if cancel_file and os.path.exists(cancel_file):
        # Escape the installer's `except Exception` mirror retry loops.
        print("Command cancelled.", file=sys.stderr, flush=True)
        raise SystemExit(130)


def emit(**data):
    print("NBC_CAMOUFOX_PROGRESS " + json.dumps(data), file=sys.stderr, flush=True)


try:
    pkgman = importlib.import_module("camoufox.pkgman")
    geoip = importlib.import_module("camoufox.geolocation")
except ModuleNotFoundError as error:
    # The shim still resolves camoufox.pkgman, but not its sibling modules.
    if error.name not in ("camoufox.pkgman", "camoufox.geolocation"):
        raise
    pkgman = importlib.import_module("camoucore.launcher.pkgman")
    geoip = importlib.import_module("camoucore.geolocation")
    multiversion = importlib.import_module("camoucore.launcher.multiversion")
    product = importlib.import_module("camoucore.camoucat.pkgman")
    importlib.import_module("camoucore.launcher.cli")
    old_api = False
else:
    old_api = True
    try:
        multiversion = importlib.import_module("camoufox.multiversion")
    except ModuleNotFoundError as error:
        if error.name != "camoufox.multiversion":
            raise
        multiversion = None

enable_release_fallback(pkgman)
if not getattr(geoip, "ALLOW_GEOIP", False):
    raise RuntimeError("The Camoufox GeoIP extra is not installed.")


def browser_executable():
    try:
        if multiversion is None:
            active = pkgman.camoufox_path(download_if_missing=False)
            root = None
            launch = pkgman.launch_path
        elif old_api:
            active = multiversion.get_active_path()
            root = pkgman.INSTALL_DIR
            launch = pkgman.launch_path
        else:
            active = product.PKGMAN.multiversion.get_active_path()
            root = product.PKGMAN.install_dir
            launch = product.PKGMAN.launch_path
        for candidate in (active, root):
            if candidate is None:
                continue
            candidate = Path(candidate)
            if multiversion is not None and not (candidate / "version.json").is_file():
                continue
            try:
                executable = Path(launch(candidate))
                if executable.is_file() and (sys.platform == "win32" or os.access(executable, os.X_OK)):
                    return str(executable.resolve())
            except Exception:
                pass
    except Exception:
        pass
    return ""


def valid_geoip_database():
    if not getattr(geoip, "ALLOW_GEOIP", False):
        return False
    try:
        import maxminddb

        config = geoip.load_geoip_config()
        path = geoip.get_mmdb_path(config=config)
        if not path.is_file():
            return False
        reader = maxminddb.open_database(str(path))
        try:
            reader.metadata()
        finally:
            reader.close()
        return True
    except Exception:
        return False


missing_browser = not browser_executable()
missing_geoip = not valid_geoip_database()


def missing_version(*args, **kwargs):
    raise FileNotFoundError("The paired Camoufox executable is missing.")


if missing_browser and multiversion is not None:
    if old_api:
        multiversion.remove_incompatible_data = lambda: None
        pkgman.installed_verstr = missing_version
        original_install = multiversion.install_versioned

        def repair_install(fetcher, replace=False):
            check_cancelled()
            return original_install(fetcher, replace=True)

        multiversion.install_versioned = repair_install
    else:
        product.PKGMAN.multiversion.remove_incompatible_data = lambda: None
        product.PKGMAN.installed_verstr = missing_version
        original_install = multiversion.Multiversion.install_versioned

        def repair_install(self, fetcher, replace=False):
            check_cancelled()
            return original_install(self, fetcher, replace=True)

        multiversion.Multiversion.install_versioned = repair_install


context = {"item": "browser"}


def observe_webdl(original):
    try:
        supports_progress = "progress_callback" in inspect.signature(original).parameters
    except (TypeError, ValueError):
        supports_progress = False

    def observed(*args, **kwargs):
        check_cancelled()
        item = context["item"]
        emit(phase="downloading", item=item, receivedBytes=0, canCancel=True)
        pending = None
        if supports_progress:
            previous = kwargs.get("progress_callback")
            last_report = None

            def progress(received, total):
                nonlocal last_report, pending
                check_cancelled()
                now = time.monotonic()
                pending = (received, total)
                if last_report is None or now - last_report >= 0.1 or received == total:
                    emit(phase="downloading", item=item, receivedBytes=received,
                         totalBytes=total, canCancel=True)
                    last_report = now
                    pending = None
                if previous:
                    previous(received, total)

            kwargs["progress_callback"] = progress
        try:
            result = original(*args, **kwargs)
        except Exception:
            check_cancelled()
            raise
        check_cancelled()
        if pending:
            emit(phase="downloading", item=item, receivedBytes=pending[0],
                 totalBytes=pending[1], canCancel=True)
        emit(phase="installing", item=item, canCancel=False)
        check_cancelled()
        return result

    return observed


modules = [pkgman, geoip, multiversion]
if not old_api:
    modules.extend((
        importlib.import_module("camoucore.download"),
        importlib.import_module("camoucore.camoucat.pkgman"),
    ))
seen = set()
for module in modules:
    if id(module) not in seen and hasattr(module, "webdl"):
        module.webdl = observe_webdl(module.webdl)
        seen.add(id(module))


original_geoip_download = geoip.download_mmdb
try:
    geoip_supports_progress = "progress_callback" in inspect.signature(original_geoip_download).parameters
except (TypeError, ValueError):
    geoip_supports_progress = False


def download_geoip(*args, **kwargs):
    check_cancelled()
    if valid_geoip_database():
        return None
    if not getattr(geoip, "ALLOW_GEOIP", False):
        return original_geoip_download(*args, **kwargs)
    context["item"] = "geoip"
    try:
        if geoip_supports_progress and "progress_callback" not in kwargs:
            kwargs["progress_callback"] = lambda received, total: check_cancelled()
        result = original_geoip_download(*args, **kwargs)
        check_cancelled()
        return result
    finally:
        context["item"] = "browser"


geoip.download_mmdb = download_geoip
if not old_api:
    cli = importlib.import_module("camoucore.launcher.cli")
    cli.download_mmdb = download_geoip


check_cancelled()
if missing_browser:
    sys.argv = ["camoufox", "fetch"]
    runpy.run_module("camoufox", run_name="__main__")
elif missing_geoip:
    download_geoip()
