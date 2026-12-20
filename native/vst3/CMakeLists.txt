# VST3 wrapper target — direct source build against the official VST3 SDK
# (no add_subdirectory of the SDK; explicit source list keeps the build
# minimal and auditable). Built only when -DSE_VST3_SDK=<path to vst3sdk>.
#
# Output on Windows: se-tremolo-vst3.vst3 (a DLL exporting GetPluginFactory
# via SMTG_EXPORT_SYMBOL = __declspec(dllexport)).
#
# Scope: SingleComponentEffect (processor+controller in one), stereo/mono,
# 32-bit float only, no custom GUI. Host loading is NOT claimed without
# observation (see README "VST3 wrapper").

if(NOT SE_VST3_SDK)
  message(FATAL_ERROR "SE_VST3_SDK not set")
endif()

set(SDK "${SE_VST3_SDK}")

set(se_vst3_sdk_sources
    # base
    ${SDK}/base/source/baseiids.cpp
    ${SDK}/base/source/fbuffer.cpp
    ${SDK}/base/source/fdebug.cpp
    ${SDK}/base/source/fdynlib.cpp
    ${SDK}/base/source/fobject.cpp
    ${SDK}/base/source/fstreamer.cpp
    ${SDK}/base/source/fstring.cpp
    ${SDK}/base/source/timer.cpp
    ${SDK}/base/source/updatehandler.cpp
    ${SDK}/base/thread/source/flock.cpp
    # pluginterfaces/base
    ${SDK}/pluginterfaces/base/conststringtable.cpp
    ${SDK}/pluginterfaces/base/coreiids.cpp
    ${SDK}/pluginterfaces/base/funknown.cpp
    ${SDK}/pluginterfaces/base/ustring.cpp
    # public.sdk/source/common
    ${SDK}/public.sdk/source/common/commoniids.cpp
    ${SDK}/public.sdk/source/common/commonstringconvert.cpp
    ${SDK}/public.sdk/source/common/memorystream.cpp
    ${SDK}/public.sdk/source/common/pluginview.cpp
    # public.sdk/source/vst
    ${SDK}/public.sdk/source/vst/vstaudioeffect.cpp
    ${SDK}/public.sdk/source/vst/vstbus.cpp
    ${SDK}/public.sdk/source/vst/vstcomponent.cpp
    ${SDK}/public.sdk/source/vst/vstcomponentbase.cpp
    ${SDK}/public.sdk/source/vst/vstinitiids.cpp
    ${SDK}/public.sdk/source/vst/vstparameters.cpp
    ${SDK}/public.sdk/source/vst/vstpresetfile.cpp
    ${SDK}/public.sdk/source/vst/vstsinglecomponenteffect.cpp
    # public.sdk/source/main (Windows entry: DllMain + module init + factory)
    ${SDK}/public.sdk/source/main/dllmain.cpp
    ${SDK}/public.sdk/source/main/moduleinit.cpp
    ${SDK}/public.sdk/source/main/pluginfactory.cpp
    # the wrapper itself
    tremolo_effect.h
    tremolo_effect.cpp
    tremolo_entry.cpp
    ${CMAKE_CURRENT_SOURCE_DIR}/../src/dsp_engine.h
)

add_library(se-tremolo-vst3 MODULE ${se_vst3_sdk_sources})

set_target_properties(se-tremolo-vst3 PROPERTIES
    PREFIX ""
    SUFFIX ".vst3"
)

target_include_directories(se-tremolo-vst3 PRIVATE
    ${SDK}
    ${CMAKE_CURRENT_SOURCE_DIR}/../src
)

target_compile_definitions(se-tremolo-vst3 PRIVATE
    WIN32
    _WINDOWS
    UNICODE
    _UNICODE
    NDEBUG
)

target_compile_features(se-tremolo-vst3 PRIVATE cxx_std_17)

# Keep the binary-level test file and also prepare the standard Windows VST3 bundle.
set(SE_BUNDLE_DIR "${CMAKE_CURRENT_BINARY_DIR}/package/$<CONFIG>/se-tremolo-vst3.vst3/Contents/x86_64-win")
add_custom_command(TARGET se-tremolo-vst3 POST_BUILD
    COMMAND ${CMAKE_COMMAND} -E make_directory "${SE_BUNDLE_DIR}"
    COMMAND ${CMAKE_COMMAND} -E copy_if_different "$<TARGET_FILE:se-tremolo-vst3>" "${SE_BUNDLE_DIR}/se-tremolo-vst3.vst3"
    VERBATIM
)

# Binary-level smoke test (no host): loads the .vst3, calls GetPluginFactory,
# instantiates the class and checks interfaces + parameter count.
add_executable(se-vst3-smoke
    host_smoke.cpp
    ${SDK}/public.sdk/source/vst/hosting/parameterchanges.cpp
    ${SDK}/public.sdk/source/common/memorystream.cpp
    ${SDK}/pluginterfaces/base/funknown.cpp
    ${SDK}/pluginterfaces/base/coreiids.cpp
    ${SDK}/base/source/baseiids.cpp
    ${SDK}/public.sdk/source/vst/vstinitiids.cpp
)
target_include_directories(se-vst3-smoke PRIVATE ${SDK})
target_compile_definitions(se-vst3-smoke PRIVATE WIN32 _WINDOWS UNICODE _UNICODE NDEBUG)
target_compile_features(se-vst3-smoke PRIVATE cxx_std_17)
add_dependencies(se-vst3-smoke se-tremolo-vst3)

# VST3 plugins must not link the debug CRT in release builds; keep defaults
# otherwise (MSVC runtime is fine for a first vertical slice).

# The second bundle registers the fourteen additional DSP effects, each with a
# stable independent class ID. The existing SE Tremolo bundle stays intact.
set(se_additional_sdk_sources ${se_vst3_sdk_sources})
list(FILTER se_additional_sdk_sources EXCLUDE REGEX "tremolo_(effect|entry)")
list(FILTER se_additional_sdk_sources EXCLUDE REGEX "dsp_engine.h")
add_library(se-effects-vst3 MODULE ${se_additional_sdk_sources} additional_entry.cpp additional_effect.h)
set_target_properties(se-effects-vst3 PROPERTIES PREFIX "" SUFFIX ".vst3")
target_include_directories(se-effects-vst3 PRIVATE ${SDK} ${CMAKE_CURRENT_SOURCE_DIR}/../src)
target_compile_definitions(se-effects-vst3 PRIVATE WIN32 _WINDOWS UNICODE _UNICODE NDEBUG NOMINMAX)
target_compile_features(se-effects-vst3 PRIVATE cxx_std_17)
set(SE_EFFECTS_BUNDLE_DIR "${CMAKE_CURRENT_BINARY_DIR}/package/$<CONFIG>/se-effects-vst3.vst3/Contents/x86_64-win")
add_custom_command(TARGET se-effects-vst3 POST_BUILD
  COMMAND ${CMAKE_COMMAND} -E make_directory "${SE_EFFECTS_BUNDLE_DIR}"
  COMMAND ${CMAKE_COMMAND} -E copy_if_different "$<TARGET_FILE:se-effects-vst3>" "${SE_EFFECTS_BUNDLE_DIR}/se-effects-vst3.vst3"
  VERBATIM)


add_executable(se-vst3-additional-smoke
  additional_smoke.cpp
  ${SDK}/public.sdk/source/vst/hosting/parameterchanges.cpp
  ${SDK}/public.sdk/source/common/memorystream.cpp
  ${SDK}/pluginterfaces/base/funknown.cpp
  ${SDK}/pluginterfaces/base/coreiids.cpp
  ${SDK}/base/source/baseiids.cpp
  ${SDK}/public.sdk/source/vst/vstinitiids.cpp)
target_include_directories(se-vst3-additional-smoke PRIVATE ${SDK})
target_compile_definitions(se-vst3-additional-smoke PRIVATE WIN32 _WINDOWS UNICODE _UNICODE NDEBUG)
target_compile_features(se-vst3-additional-smoke PRIVATE cxx_std_17)
add_dependencies(se-vst3-additional-smoke se-effects-vst3)
