@echo off
rem Build the native wrappers with the confirmed MSVC Build Tools + CMake.
rem Usage: build-native.bat [extra cmake args...]
rem Example (with VST3): build-native.bat -DSE_VST3_SDK="C:\...\vst3sdk"
setlocal
set REPO=%~dp0..
call "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvarsall.bat" x64 >nul
if errorlevel 1 ( echo VCVARS FAILED & exit /b 1 )
cmake -S "%REPO%\native" -B "%REPO%\native\build" -A x64 %*
if errorlevel 1 ( echo CMAKE CONFIGURE FAILED & exit /b 1 )
cmake --build "%REPO%\native\build" --config Release
if errorlevel 1 ( echo CMAKE BUILD FAILED & exit /b 1 )
echo BUILD OK: %REPO%\native\build\Release\se-standalone.exe
