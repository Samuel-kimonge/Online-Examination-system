cmake_minimum_required(VERSION 3.20)
project(examos_api LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

list(PREPEND CMAKE_PREFIX_PATH "${CMAKE_BINARY_DIR}/local-deps/usr")
find_package(OpenSSL REQUIRED)
find_path(HTTPLIB_INCLUDE_DIR httplib.h)
find_library(HTTPLIB_LIBRARY cpp-httplib)
if(NOT HTTPLIB_INCLUDE_DIR OR NOT HTTPLIB_LIBRARY)
  message(FATAL_ERROR "Install libcpp-httplib-dev and its runtime library")
endif()
add_library(examos_httplib INTERFACE)
target_include_directories(examos_httplib INTERFACE "${HTTPLIB_INCLUDE_DIR}")
target_compile_definitions(examos_httplib INTERFACE CPPHTTPLIB_OPENSSL_SUPPORT)
target_link_libraries(examos_httplib INTERFACE "${HTTPLIB_LIBRARY}" OpenSSL::SSL OpenSSL::Crypto)

find_package(nlohmann_json CONFIG REQUIRED)

add_executable(examos-api src/main.cpp)
target_link_libraries(examos-api PRIVATE examos_httplib nlohmann_json::nlohmann_json)
target_compile_options(examos-api PRIVATE -Wall -Wextra -Wpedantic)