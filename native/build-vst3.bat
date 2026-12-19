@echo off
setlocal
set REPO=C:\Users\jason\api-programs\studio-effects
set SDK=C:\Users\jason\Documents\Codex\2026-12-19\Vibe Takeover Source Custody v1\Studio Effects toolchain\vst3sdk
call "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvarsall.bat" x64 >nul
if errorlevel 1 ( echo VCVARS FAILED & exit /b 1 )
cmake -S "%REPO%\native" -B "%REPO%\native\build" -A x64 -DSE_VST3_SDK="%SDK%"
if errorlevel 1 ( echo CONFIGURE FAILED & exit /b 1 )
cmake --build "%REPO%\native\build" --config Release
if errorlevel 1 ( echo BUILD FAILED & exit /b 1 )
echo VST3 BUILD OK
dir /b "%REPO%\native\build\Release\*.vst3" 2>nul
dir /b "%REPO%\native\build\vst3\Release\*.vst3" 2>nul
