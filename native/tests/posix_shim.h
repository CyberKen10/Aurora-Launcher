// Solo para pruebas en Linux: lo mínimo de la API de Windows que usa shared.h,
// con memoria compartida POSIX (/dev/shm/aurora_overlay_test).
#pragma once
#include <fcntl.h>
#include <stdint.h>
#include <stddef.h>
#include <sys/mman.h>
#include <time.h>
#include <unistd.h>

typedef void* HANDLE;
typedef uint32_t DWORD;
typedef int BOOL;
#ifndef FALSE
#define FALSE 0
#endif
#define FILE_MAP_READ 4
#define FILE_MAP_WRITE 2
#define AURORA_POSIX_SHM "/aurora_overlay_test"

static inline DWORD GetTickCount(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return (DWORD)((uint64_t)t.tv_sec * 1000u + (uint64_t)t.tv_nsec / 1000000u);
}
static inline DWORD GetCurrentProcessId(void) { return (DWORD)getpid(); }
#define MemoryBarrier() __sync_synchronize()
static inline HANDLE OpenFileMappingW(DWORD, BOOL, const wchar_t*) {
  int fd = shm_open(AURORA_POSIX_SHM, O_RDWR, 0);
  return fd < 0 ? NULL : (HANDLE)(intptr_t)(fd + 1);
}
static inline void* MapViewOfFile(HANDLE h, DWORD, DWORD, DWORD, size_t size) {
  void* p = mmap(NULL, size, PROT_READ | PROT_WRITE, MAP_SHARED, (int)(intptr_t)h - 1, 0);
  return p == MAP_FAILED ? NULL : p;
}
static inline BOOL UnmapViewOfFile(void* p) { (void)p; return 1; }
static inline BOOL CloseHandle(HANDLE h) { close((int)(intptr_t)h - 1); return 1; }
