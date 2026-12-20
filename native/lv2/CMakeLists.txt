find_path(SE_LV2_INCLUDE_DIR NAMES lv2/core/lv2.h)
if(NOT SE_LV2_INCLUDE_DIR)
  message(FATAL_ERROR "Set SE_LV2_INCLUDE_DIR to the official LV2 include directory")
endif()

add_library(se-effects-lv2 MODULE lv2_adapter.cpp)
set_target_properties(se-effects-lv2 PROPERTIES PREFIX "")
target_include_directories(se-effects-lv2 PRIVATE "${SE_LV2_INCLUDE_DIR}")
target_compile_features(se-effects-lv2 PRIVATE cxx_std_17)

add_executable(se-lv2-metadata lv2_metadata.cpp)
target_compile_features(se-lv2-metadata PRIVATE cxx_std_17)
add_executable(se-lv2-smoke lv2_smoke.cpp)
target_include_directories(se-lv2-smoke PRIVATE "${SE_LV2_INCLUDE_DIR}")
target_compile_features(se-lv2-smoke PRIVATE cxx_std_17)
if(CMAKE_DL_LIBS)
  target_link_libraries(se-lv2-smoke PRIVATE "${CMAKE_DL_LIBS}")
endif()

set(SE_LV2_BUNDLE_DIR "${CMAKE_CURRENT_BINARY_DIR}/package/$<CONFIG>/se-effects.lv2")

add_custom_target(se-lv2-bundle ALL
  COMMAND ${CMAKE_COMMAND} -E make_directory "${SE_LV2_BUNDLE_DIR}"
  COMMAND ${CMAKE_COMMAND} -E copy_if_different "$<TARGET_FILE:se-effects-lv2>" "${SE_LV2_BUNDLE_DIR}/$<TARGET_FILE_NAME:se-effects-lv2>"
  COMMAND "$<TARGET_FILE:se-lv2-metadata>" "${SE_LV2_BUNDLE_DIR}" "$<TARGET_FILE_NAME:se-effects-lv2>"
  DEPENDS se-effects-lv2 se-lv2-metadata
  VERBATIM)
add_dependencies(se-lv2-smoke se-lv2-bundle)
