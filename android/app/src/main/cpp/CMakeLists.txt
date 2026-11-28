cmake_minimum_required(VERSION 3.22.1)
project("soundgig_native")

find_package(oboe REQUIRED CONFIG)

add_library(soundgig_ffi SHARED IMPORTED)
set_target_properties(soundgig_ffi PROPERTIES
    IMPORTED_LOCATION "${CMAKE_CURRENT_SOURCE_DIR}/../jniLibs/${ANDROID_ABI}/libsoundgig_ffi.so"
    IMPORTED_SONAME "libsoundgig_ffi.so"
)

add_library(soundgig_native SHARED oboe_engine.cpp)

target_link_libraries(soundgig_native
    soundgig_ffi
    oboe::oboe
    android
    log
)
