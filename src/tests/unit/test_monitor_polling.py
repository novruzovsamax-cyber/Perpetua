import threading
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from service.client import Client
from utils.screen import Screen


@pytest.mark.anyio
async def test_client_monitor_poll_does_not_run_on_the_input_loop(monkeypatch):
    client = object.__new__(Client)
    client._connected = True
    client._running = True
    client._known_monitors_signature = ()
    client.MONITOR_WATCH_INTERVAL = 0
    threads = []

    def get_monitors():
        threads.append(threading.get_ident())
        client._running = False
        return []

    monkeypatch.setattr(Screen, "get_monitors", get_monitors)
    await client._monitor_watch_loop()
    assert threads and threads[0] != threading.get_ident()


def test_wayland_monitor_queries_reuse_one_registry(monkeypatch):
    from utils.screen._linux import Screen as LinuxScreen

    registry = SimpleNamespace(
        outputs={
            1: (
                0,
                4,
                SimpleNamespace(
                    x=0,
                    y=0,
                    size=(1920, 1080),
                    transform=0,
                    scale=1,
                    physical_size=(600, 340),
                ),
            )
        }
    )
    display = Mock()
    open_registry = Mock(
        side_effect=lambda: setattr(LinuxScreen, "_wl_registry", registry)
    )
    monkeypatch.setattr(LinuxScreen, "_wl_display", display)
    monkeypatch.setattr(LinuxScreen, "_wl_registry", None)
    monkeypatch.setattr(LinuxScreen, "_open_wl_registry", open_registry)
    assert LinuxScreen._monitors_wl_output()[0].width == 1920
    registry.outputs[1][2].size = (1280, 720)
    assert LinuxScreen._monitors_wl_output()[0].width == 1280
    open_registry.assert_called_once()
    assert display.dispatch_pending.call_count == 2
    display.dispatch_timeout.assert_not_called()
