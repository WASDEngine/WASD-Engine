@rem Stands in for Emscripten's compiler on Windows, as em++ does on a Mac.
@echo Emscripten's SDK is not installed: em++ %* 1>&2
@exit /b 1
