#  Perpetua - open-source and cross-platform KVM software.
#  Copyright (c) 2026 Federico Izzi.
#
#  This program is free software: you can redistribute it and/or modify
#  it under the terms of the GNU General Public License as published by
#  the Free Software Foundation, either version 3 of the License, or
#  (at your option) any later version.
#
#  This program is distributed in the hope that it will be useful,
#  but WITHOUT ANY WARRANTY; without even the implied warranty of
#  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
#  GNU General Public License for more details.
#
#  You should have received a copy of the GNU General Public License
#  along with this program.  If not, see <https://www.gnu.org/licenses/>.
#

import os
from concurrent.futures import ThreadPoolExecutor

from . import _base
from ._monitor import MonitorInfo

_IS_WAYLAND = (
    "WAYLAND_DISPLAY" in os.environ or os.environ.get("XDG_SESSION_TYPE") == "wayland"
)


class Screen(_base.Screen):
    # python-wayland dispatches callbacks on the thread that registered them.
    # Use one worker for the lifetime of the monitor registry.
    _wl_executor = ThreadPoolExecutor(
        max_workers=1, thread_name_prefix="wayland-monitors"
    )
    _wl_display = None
    _wl_registry = None

    @classmethod
    def get_size(cls) -> tuple[int, int]:
        if _IS_WAYLAND:
            return cls._get_size_wayland()
        return cls._get_size_x11()

    @classmethod
    def get_virtual_bbox(cls) -> tuple[int, int, int, int]:
        """Union of every connected output's geometry."""
        try:
            monitors = cls._enumerate_monitors()
        except Exception:
            monitors = None
        if not monitors:
            return super().get_virtual_bbox()
        min_x = min(m.min_x for m in monitors)
        min_y = min(m.min_y for m in monitors)
        max_x = max(m.max_x for m in monitors)
        max_y = max(m.max_y for m in monitors)
        if (max_x - min_x) <= 0 or (max_y - min_y) <= 0:
            return super().get_virtual_bbox()
        return min_x, min_y, max_x, max_y

    @classmethod
    def get_monitors(cls) -> list[MonitorInfo]:
        try:
            monitors = cls._enumerate_monitors()
        except Exception:
            monitors = None
        if not monitors:
            return super().get_monitors()
        return list(monitors)

    @classmethod
    def _enumerate_monitors(cls) -> "list[MonitorInfo] | None":
        if _IS_WAYLAND:
            return cls._monitors_wayland()
        return cls._monitors_x11()

    @classmethod
    def _monitors_x11(cls) -> "list[MonitorInfo] | None":
        """Xinerama enumeration with root-screen fallback."""
        try:
            from Xlib import display as xdisplay
            from Xlib.ext import xinerama

            d = xdisplay.Display()
            try:
                sizes = {}
                try:
                    for m in d.screen().root.xrandr_get_monitors().monitors:
                        size = (m.width_in_millimeters, m.height_in_millimeters)
                        if all(0 < n <= 10000 for n in size):
                            sizes[(m.x, m.y, m.width_in_pixels, m.height_in_pixels)] = (
                                size
                            )
                except Exception:
                    pass  # RandR before 1.5, or missing EDID.
                if d.has_extension("XINERAMA"):
                    info = xinerama.query_screens(d).screens
                    if info:
                        monitors: list[MonitorInfo] = []
                        for idx, s in enumerate(info):
                            monitors.append(
                                MonitorInfo(
                                    monitor_id=idx,
                                    min_x=int(s.x),
                                    min_y=int(s.y),
                                    max_x=int(s.x + s.width),
                                    max_y=int(s.y + s.height),
                                    # Xinerama has no primary flag; assume index 0.
                                    is_primary=(idx == 0),
                                    physical_size_mm=sizes.get(
                                        (s.x, s.y, s.width, s.height)
                                    ),
                                )
                            )
                        return monitors
                screen = d.screen()
                return [
                    MonitorInfo(
                        monitor_id=0,
                        min_x=0,
                        min_y=0,
                        max_x=int(screen.width_in_pixels),
                        max_y=int(screen.height_in_pixels),
                        is_primary=True,
                        physical_size_mm=sizes.get(
                            (0, 0, screen.width_in_pixels, screen.height_in_pixels)
                        ),
                    )
                ]
            finally:
                d.close()
        except Exception:
            return None

    @classmethod
    def _monitors_wayland(cls) -> "list[MonitorInfo] | None":
        """Wayland monitors: libei regions when a RemoteDesktop session is live.

        ``wl_output`` modes are physical pixels placed at logical origins, so
        any scaling makes rectangles overlap. The regions of the injection
        device are logical, scaled, and in the very space absolute motion
        uses. ``wl_output`` still provides ids and names, matched by origin,
        so saved placements keep pointing at the same monitor.
        """
        outputs = cls._monitors_wl_output() or []
        regions = _ei_regions()
        if not regions:
            return outputs or None
        return _merge_regions(outputs, regions)

    @classmethod
    def _monitors_wl_output(cls) -> "list[MonitorInfo] | None":
        return cls._wl_executor.submit(cls._read_wl_outputs).result()

    @classmethod
    def _read_wl_outputs(cls) -> "list[MonitorInfo] | None":
        if cls._wl_registry is None:
            cls._open_wl_registry()
        display, registry = cls._wl_display, cls._wl_registry
        display.dispatch_pending()
        if not registry.outputs or any(
            output.size is None for _, _, output in registry.outputs.values()
        ):
            # Bound initialization time even when the compositor reports no
            # outputs, or an older wl_output never sends its done event.
            for _ in range(4):
                display.dispatch_timeout(0.025)
                if registry.outputs and all(
                    output.size for _, _, output in registry.outputs.values()
                ):
                    break

        monitors = []
        for idx, _, output in registry.outputs.values():
            if output.size is None:
                continue
            w, h = output.size
            if output.transform & 1:
                w, h = h, w
            w, h = max(1, w // output.scale), max(1, h // output.scale)
            monitors.append(
                MonitorInfo(
                    monitor_id=idx,
                    min_x=output.x,
                    min_y=output.y,
                    max_x=output.x + w,
                    max_y=output.y + h,
                    is_primary=not monitors,
                    scaling_factor=float(output.scale),
                    physical_size_mm=output.physical_size,
                )
            )
        return monitors or None

    @classmethod
    def _open_wl_registry(cls) -> None:
        try:
            import wayland as _wayland
            from wayland.client import wayland_class as _wayland_class

            @_wayland_class("wl_registry")
            class _WlRegistry(_wayland.wl_registry):
                def __init__(self):
                    super().__init__()
                    self.outputs = {}
                    self.next_id = 0

                def on_global(self, name, interface, version):
                    if interface == "wl_output":
                        version = min(version, 4)
                        output = self.bind(name, interface, version)  # ty:ignore[missing-argument]
                        self.outputs[name] = self.next_id, version, output
                        self.next_id += 1

                def on_global_remove(self, name):
                    entry = self.outputs.pop(name, None)
                    if entry is not None and entry[1] >= 3:
                        entry[2].release()

            @_wayland_class("wl_output")
            class _WlOutput(_wayland.wl_output):
                def __init__(self):
                    super().__init__()
                    self.x = 0
                    self.y = 0
                    self.size: tuple[int, int] | None = None
                    self.physical_size: tuple[int, int] | None = None
                    self.transform = 0
                    self.scale = 1

                def on_geometry(
                    self,
                    x,
                    y,
                    physical_width,
                    physical_height,
                    subpixel,
                    make,
                    model,
                    transform,
                ):
                    self.x = x
                    self.y = y
                    self.transform = transform
                    if 0 < physical_width <= 10000 and 0 < physical_height <= 10000:
                        self.physical_size = (physical_width, physical_height)
                        if transform & 1:
                            self.physical_size = self.physical_size[::-1]

                def on_scale(self, factor):
                    self.scale = max(1, factor)

                def on_mode(self, flags, width, height, refresh):
                    if flags & 1:  # current mode
                        self.size = (width, height)

            if cls._wl_display is None:
                cls._wl_display = _wayland.wl_display()
            cls._wl_registry = cls._wl_display.get_registry()
        except Exception:
            cls._wl_registry = None
            raise

    @classmethod
    def _get_size_x11(cls) -> tuple[int, int]:
        try:
            from Xlib import display as xdisplay

            d = xdisplay.Display()
            screen = d.screen()
            width = screen.width_in_pixels
            height = screen.height_in_pixels
            d.close()
            return width, height
        except Exception:
            print("Unable to get screen size. Display may not be available.")
            return 0, 0

    @classmethod
    def _get_size_wayland(cls) -> tuple[int, int]:
        try:
            monitors = cls._monitors_wayland()
            if monitors:
                primary = next((m for m in monitors if m.is_primary), monitors[0])
                return primary.width, primary.height
        except Exception:
            pass
        return 0, 0

    @classmethod
    def is_screen_locked(cls) -> bool:
        return False

    @classmethod
    def hide_icon(cls):
        pass


def _ei_regions() -> list[tuple[int, int, int, int, float]]:
    try:
        from input.mouse.backend._libei import remote_desktop_regions
    except Exception:
        return []
    try:
        return remote_desktop_regions()
    except Exception:
        return []


def _merge_regions(
    outputs: list[MonitorInfo], regions: list[tuple[int, int, int, int, float]]
) -> list[MonitorInfo]:
    by_origin = {(o.min_x, o.min_y): o for o in outputs}
    next_id = max((o.monitor_id for o in outputs), default=-1) + 1
    merged = []
    for x, y, w, h, scale in sorted(regions, key=lambda r: (r[1], r[0])):
        output = by_origin.get((x, y))
        if output is not None:
            monitor_id, name, primary = (
                output.monitor_id,
                output.name,
                output.is_primary,
            )
        else:
            monitor_id, name, primary = next_id, "", False
            next_id += 1
        merged.append(
            MonitorInfo(
                monitor_id=monitor_id,
                min_x=x,
                min_y=y,
                max_x=x + w,
                max_y=y + h,
                is_primary=primary,
                name=name,
                scaling_factor=scale,
                physical_size_mm=output.physical_size_mm
                if output is not None
                else None,
            )
        )
    if merged and not any(m.is_primary for m in merged):
        from dataclasses import replace

        merged[0] = replace(merged[0], is_primary=True)
    return merged
