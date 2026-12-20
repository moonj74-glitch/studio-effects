# Native wrappers for studio-effects (vertical slice: tremolo).
# One shared C++ DSP engine (native/src/dsp_engine.h) consumed by every
# wrapper: the standalone CLI now, the VST3 wrapper next (see README).
cmake_minimum_required(VERSION 3.16)
project(studio_effects_native LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

add_executable(se-standalone src/standalone_main.cpp)
target_include_directories(se-standalone PRIVATE src)

# VST3 wrapper target is added when the SDK path is supplied:
#   cmake -B build -DSE_VST3_SDK=<path to vst3sdk>
# (direct source build, see native/vst3/CMakeLists.txt and README).
if(SE_VST3_SDK)
  add_subdirectory(vst3)
endif()

# Additional cores use the same utility/engine contract; original Tremolo target remains.
add_executable(se-effects-standalone src/effects_standalone.cpp)
target_include_directories(se-effects-standalone PRIVATE src)

option(SE_BUILD_LV2 "Build the optional LV2 effects bundle" OFF)
if(SE_BUILD_LV2)
  add_subdirectory(lv2)
endif()
