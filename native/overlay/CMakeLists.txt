# Barra rápida dentro del juego (Windows).
#
#   cmake -S native/overlay -B native/build64 -A x64   && cmake --build native/build64 --config Release
#   cmake -S native/overlay -B native/build32 -A Win32 && cmake --build native/build32 --config Release
#
# Genera en native/bin:
#   aurora_overlay64.dll / aurora_overlay32.dll  DLL para juegos DirectX 9/11/12 y OpenGL
#   aurora_inject64.exe  / aurora_inject32.exe   carga esa DLL en el juego
#   aurora_vk64.dll                              capa de Vulkan (solo 64 bits)
#
# La capa de Vulkan necesita las cabeceras oficiales (Vulkan-Headers) en
# native/third_party/Vulkan-Headers (el workflow de GitHub las descarga).
cmake_minimum_required(VERSION 3.20)
project(aurora_overlay C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
# CRT estático: la DLL no depende de que el juego traiga las mismas librerías de Visual C++
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")

set(THIRD_PARTY "${CMAKE_CURRENT_SOURCE_DIR}/../third_party")
set(VULKAN_HEADERS "${THIRD_PARTY}/Vulkan-Headers/include" CACHE PATH "Cabeceras de Vulkan")
set(AURORA_OUT "${CMAKE_CURRENT_SOURCE_DIR}/../bin" CACHE PATH "Carpeta de salida")

if(CMAKE_SIZEOF_VOID_P EQUAL 8)
  set(BITS 64)
else()
  set(BITS 32)
endif()

foreach(cfg "" _DEBUG _RELEASE _RELWITHDEBINFO _MINSIZEREL)
  set(CMAKE_RUNTIME_OUTPUT_DIRECTORY${cfg} "${AURORA_OUT}")
  set(CMAKE_LIBRARY_OUTPUT_DIRECTORY${cfg} "${AURORA_OUT}")
endforeach()

if(MSVC)
  add_compile_options(/W3 /utf-8)
  add_compile_definitions(_CRT_SECURE_NO_WARNINGS UNICODE _UNICODE)
else()
  add_compile_definitions(UNICODE _UNICODE)
endif()

add_library(minhook STATIC
  ${THIRD_PARTY}/minhook/src/buffer.c
  ${THIRD_PARTY}/minhook/src/hook.c
  ${THIRD_PARTY}/minhook/src/trampoline.c
  ${THIRD_PARTY}/minhook/src/hde/hde32.c
  ${THIRD_PARTY}/minhook/src/hde/hde64.c)
target_include_directories(minhook PUBLIC ${THIRD_PARTY}/minhook/include)

add_library(aurora_overlay SHARED main.cpp dxgi_hook.cpp d3d12_render.cpp d3d9_hook.cpp gl_hook.cpp input_block.cpp)
set_target_properties(aurora_overlay PROPERTIES OUTPUT_NAME "aurora_overlay${BITS}" PREFIX "")
target_link_libraries(aurora_overlay PRIVATE minhook gdi32 user32)

add_executable(aurora_inject inject.cpp)
set_target_properties(aurora_inject PROPERTIES OUTPUT_NAME "aurora_inject${BITS}")
if(NOT MSVC)
  target_link_options(aurora_inject PRIVATE -municode)
endif()

if(BITS EQUAL 64 AND EXISTS "${VULKAN_HEADERS}/vulkan/vk_layer.h")
  add_library(aurora_vk SHARED vk_layer.cpp input_block.cpp)
  set_target_properties(aurora_vk PROPERTIES OUTPUT_NAME "aurora_vk64" PREFIX "")
  target_include_directories(aurora_vk PRIVATE ${VULKAN_HEADERS})
  target_link_libraries(aurora_vk PRIVATE minhook)
elseif(BITS EQUAL 64)
  message(WARNING "No están las cabeceras de Vulkan: no se compila la capa de Vulkan")
endif()

if(NOT MSVC)
  foreach(t aurora_overlay aurora_inject)
    target_link_options(${t} PRIVATE -static -static-libgcc -static-libstdc++)
  endforeach()
  if(TARGET aurora_vk)
    target_link_options(aurora_vk PRIVATE -static -static-libgcc -static-libstdc++)
  endif()
endif()

# Pruebas (no van en el instalador): cmake -DAURORA_TESTS=ON
option(AURORA_TESTS "Compilar las pruebas" OFF)
if(AURORA_TESTS)
  add_executable(fake_aurora ../tests/fake_aurora.cpp)
  add_executable(gfx_game ../tests/gfx_game.cpp)
  target_link_libraries(gfx_game PRIVATE d3d11 d3d12 dxgi d3d9 opengl32 gdi32)
  foreach(t fake_aurora gfx_game)
    set_target_properties(${t} PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/tests"
      RUNTIME_OUTPUT_DIRECTORY_RELEASE "${CMAKE_BINARY_DIR}/tests" RUNTIME_OUTPUT_DIRECTORY_DEBUG "${CMAKE_BINARY_DIR}/tests")
    if(NOT MSVC)
      target_link_options(${t} PRIVATE -static)
    endif()
  endforeach()
endif()
