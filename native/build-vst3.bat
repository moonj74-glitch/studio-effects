@echo off
rem Usage: build-vst3.bat "C:\path\to\vst3sdk"  (or set SE_VST3_SDK)
setlocal
set "REPO=%~dp0.."
set "SDK=%~1"
if not defined SDK set "SDK=%SE_VST3_SDK%"
if not defined SDK (
  echo Supply the approved Steinberg SDK path as the first argument or SE_VST3_SDK.
  exit /b 2
)
if "%SDK:~-1%"=="\" set "SDK=%SDK:~0,-1%"
if not exist "%SDK%\pluginterfaces\vst\ivstaudioprocessor.h" (
  echo VST3 SDK path is invalid.
  exit /b 2
)
call "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvarsall.bat" x64 >nul
if errorlevel 1 ( echo VCVARS FAILED & exit /b 1 )
cmake -S "%REPO%\native" -B "%REPO%\native\build" -A x64 "-DSE_VST3_SDK=%SDK%"
if errorlevel 1 ( echo CONFIGURE FAILED & exit /b 1 )
cmake --build "%REPO%\native\build" --config Release
if errorlevel 1 ( echo BUILD FAILED & exit /b 1 )
echo VST3 BUILD OK: %REPO%\native\build\vst3\package\Release\se-tremolo-vst3.vst3
