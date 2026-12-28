"""Read Camoufox runtime readiness without installing or downloading anything."""

import importlib
import importlib.metadata
import json
import os
from pathlib import Path


def _version_tuple(value):
    parts = []
    for part in value.split("."):
        digits = ""
        for char in part:
            if not char.isdigit():
                break
            digits += char
        if not digits:
            break
        parts.append(int(digits))
    return tuple((parts + [0, 0, 0])[:3])


def _valid_mmdb(path, old_geoip2):
    if old_geoip2:
        import geoip2.database

        with geoip2.database.Reader(str(path)) as reader:
            reader.metadata()
    else:
        import maxminddb

        with maxminddb.open_database(str(path)) as reader:
            reader.metadata()


def _probe():
    result = {"packages": False, "browser": "", "geoip": False}
    try:
        camoufox_version = _version_tuple(importlib.metadata.version("camoufox"))
        import camoufox.sync_api  # noqa: F401

        modern_shim = camoufox_version >= (0, 5, 11)
        if modern_shim:
            camoucat_version = _version_tuple(importlib.metadata.version("camoucat"))
            from camoucat.pkgman import camoucat_path, launch_path
            import maxminddb  # noqa: F401
            import camoucore.geolocation as geolocation

            browser_path = camoucat_path
            old_geoip2 = False
            geoip_extra = camoucat_version >= (0, 5, 12) and bool(geolocation.ALLOW_GEOIP)
        else:
            from camoufox.pkgman import camoufox_path, launch_path
            import camoufox.geolocation as geolocation

            browser_path = camoufox_path
            old_geoip2 = camoufox_version < (0, 5, 7)
            if old_geoip2:
                import geoip2.database  # noqa: F401
            else:
                import maxminddb  # noqa: F401
            geoip_extra = bool(geolocation.ALLOW_GEOIP)
    except (ModuleNotFoundError, importlib.metadata.PackageNotFoundError):
        # Other import failures (e.g. a locked library) are not proof of missing packages.
        return result

    result["packages"] = bool(geoip_extra)
    if modern_shim:
        manager = getattr(browser_path, "__self__", None)
        versions = getattr(manager, "multiversion", None)
        if versions is None or not callable(getattr(versions, "remove_incompatible_data", None)):
            raise RuntimeError("Unrecognized modern Camoucat package manager")
    else:
        try:
            versions = importlib.import_module("camoufox.multiversion")
        except ModuleNotFoundError:
            versions = None

    try:
        # Both path resolvers can erase an unmarked cache and change the
        # active build, even with downloads disabled. This process only probes.
        if versions is not None:
            setattr(versions, "save_config", lambda *args, **kwargs: None)
            if hasattr(versions, "remove_incompatible_data"):
                setattr(versions, "remove_incompatible_data", lambda: None)
            elif not versions.COMPAT_FLAG.exists():
                # Earlier packages inline the destructive cleanup.
                raise FileNotFoundError("Unmarked Camoufox cache")
        root = browser_path(download_if_missing=False)
        executable = launch_path(root)
        if os.path.isfile(executable) and os.access(executable, os.X_OK):
            result["browser"] = os.path.abspath(os.fspath(executable))
    except PermissionError:
        raise
    except Exception:
        pass

    # Older fetchers can pick a Camoucat archive and delete an existing build
    # before downloading. Migrate only for browser repair, not for GeoIP alone.
    if not result["browser"] and camoufox_version < (0, 5, 9):
        result["upgradeForBrowser"] = True

    if geoip_extra:
        try:
            database = Path(geolocation.get_mmdb_path("ipv4"))
            if database.is_file():
                _valid_mmdb(database, old_geoip2)
                result["geoip"] = True
        except PermissionError:
            raise
        except Exception:
            pass

    return result


print(json.dumps(_probe(), separators=(",", ":")))
