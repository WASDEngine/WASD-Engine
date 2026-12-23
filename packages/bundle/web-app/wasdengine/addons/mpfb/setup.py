"""Bind the downloaded MPFB services to the local character creator in this bpy worker."""

import importlib
import importlib.util
import sys
from pathlib import Path

import bpy


def setup(module, assets):
    bpy.context.preferences.addons[module].preferences.mpfb_second_root = assets
    services = importlib.import_module(module + ".services")
    services.LocationService.update_second_root()
    services.AssetService.update_all_asset_lists()

    # The catalog copies this directory next to setup.py, outside the desktop app.
    # Never put the add-on store on the worker's Python path.
    name = "wasd_mpfb"
    source = Path(__file__).with_name("portraits") / "__init__.py"
    spec = importlib.util.spec_from_file_location(name, source)
    creator = importlib.util.module_from_spec(spec)
    sys.modules[name] = creator
    try:
        spec.loader.exec_module(creator)
        creator.configure(services, Path(assets))
    except Exception:
        del sys.modules[name]
        raise
