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

from dataclasses import dataclass, replace

from model.geometry import BoxMixin


@dataclass(frozen=True)
class MonitorInfo(BoxMixin):
    """Geometry + metadata for a single connected display.

    Coordinates are in the OS global display space (primary monitor's
    top-left on macOS/Windows; X root origin on Linux/X11).
    """

    monitor_id: int
    min_x: int
    min_y: int
    max_x: int
    max_y: int
    is_primary: bool = False
    name: str = ""
    scaling_factor: float = 1.0
    physical_size_mm: tuple[int, int] | None = None
    workspace: tuple[int, int, int, int] | None = None

    @property
    def layout_key(self) -> str:
        return self.name or str(self.monitor_id)

    def in_workspace(self) -> "MonitorInfo":
        if self.workspace is None:
            return self
        x0, y0, x1, y1 = self.workspace
        return replace(self, min_x=x0, min_y=y0, max_x=x1, max_y=y1, workspace=None)

    @property
    def width(self) -> int:
        return self.max_x - self.min_x

    @property
    def height(self) -> int:
        return self.max_y - self.min_y

    @property
    def bbox(self) -> tuple[int, int, int, int]:
        return self.min_x, self.min_y, self.max_x, self.max_y

    def contains(self, x: float, y: float) -> bool:
        return self.min_x <= x < self.max_x and self.min_y <= y < self.max_y

    def to_dict(self) -> dict:
        return {
            "monitor_id": self.monitor_id,
            "min_x": self.min_x,
            "min_y": self.min_y,
            "max_x": self.max_x,
            "max_y": self.max_y,
            "is_primary": self.is_primary,
            "name": self.name,
            "scaling_factor": self.scaling_factor,
            **(
                {"physical_size_mm": list(self.physical_size_mm)}
                if self.physical_size_mm
                else {}
            ),
            **({"workspace": list(self.workspace)} if self.workspace else {}),
        }

    @classmethod
    def from_dict(cls, data: dict) -> "MonitorInfo":
        size = data.get("physical_size_mm")
        physical_size = None
        if isinstance(size, (list, tuple)) and len(size) == 2:
            w, h = size
            if type(w) is int and type(h) is int and 0 < w <= 10000 and 0 < h <= 10000:
                physical_size = (w, h)
        return cls(
            monitor_id=int(data["monitor_id"]),
            min_x=int(data["min_x"]),
            min_y=int(data["min_y"]),
            max_x=int(data["max_x"]),
            max_y=int(data["max_y"]),
            is_primary=bool(data.get("is_primary", False)),
            name=str(data.get("name", "")),
            scaling_factor=float(data.get("scaling_factor", 1.0)),
            physical_size_mm=physical_size,
        )
