import sys
from unittest.mock import AsyncMock, MagicMock

import pytest

from event import ClientDisconnectedEvent


@pytest.mark.skipif(sys.platform != "win32", reason="Windows Raw Input capture")
@pytest.mark.anyio
async def test_unrelated_disconnect_keeps_the_windows_capture():
    from input.mouse._win import ServerMouseListener

    mouse = object.__new__(ServerMouseListener)
    mouse._capture_client = "active"
    mouse._disable_capture = AsyncMock()
    await mouse._on_client_disconnected_show_cursor(
        ClientDisconnectedEvent(client_uid="other"),
    )
    mouse._disable_capture.assert_not_awaited()
    await mouse._on_client_disconnected_show_cursor(
        ClientDisconnectedEvent(client_uid="active"),
    )
    mouse._disable_capture.assert_awaited_once()


@pytest.mark.anyio
async def test_x11_restore_ignores_a_stale_local_event():
    from input.cursor._x11_visibility import X11CursorVisibility

    visibility = X11CursorVisibility(MagicMock())
    display = visibility._display = MagicMock()
    listener = visibility._listener = MagicMock()
    token = visibility._token = object()
    await visibility.show(object())
    display.close.assert_not_called()
    visibility._restore_from_input(token)
    await visibility._restore_task
    display.close.assert_called_once()
    listener.stop.assert_called_once()


@pytest.mark.skipif(sys.platform != "win32", reason="Windows Raw Input capture")
def test_windows_cursor_hide_is_scoped_to_the_pinned_window():
    from input.mouse._win import _RawMouseCapture, _WM_SETCURSOR

    capture = object.__new__(_RawMouseCapture)
    capture._user32 = MagicMock()
    capture._DefWindowProcW = MagicMock(return_value=0)
    capture._pinned = True
    assert capture._wndproc(1, _WM_SETCURSOR, 0, 0) == 1
    capture._user32.SetCursor.assert_called_once_with(None)
    capture._release_clip()
    capture._user32.ClipCursor.assert_called_once_with(None)
    capture._user32.SetCursor.reset_mock()
    assert capture._wndproc(1, _WM_SETCURSOR, 0, 0) == 0
    capture._user32.SetCursor.assert_not_called()
