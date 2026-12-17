"""Hide an idle X11 client pointer for the lifetime of an X connection."""

import asyncio


class X11CursorVisibility:
    def __init__(self, logger):
        self._logger = logger
        self._lock = asyncio.Lock()
        self._display = None
        self._listener = None
        self._token = None
        self._restore_task = None

    async def hide(self):
        async with self._lock:
            if self._display is not None:
                return
            loop = asyncio.get_running_loop()
            operation = asyncio.create_task(asyncio.to_thread(self._hide, loop))
            try:
                await asyncio.shield(operation)
            except asyncio.CancelledError:
                await operation
                await asyncio.to_thread(self._show)
                raise

    def _hide(self, loop):
        from Xlib.display import Display
        from pynput.mouse import Listener

        token = object()

        def local_input(*_):
            try:
                loop.call_soon_threadsafe(self._restore_from_input, token)
            except RuntimeError:
                pass  # The display connection also closes when the daemon exits.
            return False

        try:
            self._display = Display()
            if not (
                self._display.has_extension("XFIXES")
                and self._display.has_extension("RECORD")
            ):
                self._show()
                return
            if self._display.xfixes_query_version().major_version < 4:
                self._show()
                return
            self._token = token
            self._listener = Listener(
                on_move=local_input,
                on_click=local_input,
                on_scroll=local_input,
            )
            self._display.screen().root.xfixes_hide_cursor()
            self._display.sync()
            self._listener.start()
        except Exception as exc:
            self._logger.debug("Could not hide the idle X11 cursor", error=str(exc))
            self._show()

    def _restore_from_input(self, token):
        if self._token is token:
            self._restore_task = asyncio.create_task(self.show(token))

    async def show(self, token=None):
        async with self._lock:
            if token is None or token is self._token:
                await asyncio.to_thread(self._show)

    def _show(self):
        self._token = None
        display, self._display = self._display, None
        listener, self._listener = self._listener, None
        if display is not None:
            try:
                # XFixes drops this connection's hide request automatically.
                display.close()
            except Exception as exc:
                self._logger.debug(
                    "Could not close the X11 cursor connection", error=str(exc)
                )
        if listener is not None:
            listener.stop()
