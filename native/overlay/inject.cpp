// Carga la DLL de la barra en el proceso de un juego (LoadLibraryW en un hilo remoto).
//
//   aurora_inject64.exe <pid> <ruta de la DLL>
//
// Hay una versión de 64 bits y otra de 32 bits: cada una solo puede cargar la DLL de
// su mismo tipo. Códigos de salida:
//   0 cargada · 1 argumentos · 2 el proceso no existe · 3 sin permiso (el juego va
//   como administrador) · 4 no se pudo crear el hilo · 5 la DLL no se cargó ·
//   6 el juego es de otro tipo (32/64 bits) · 7 no se pudo escribir en el proceso
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdio.h>
#include <stdlib.h>
#include <wchar.h>

int wmain(int argc, wchar_t** argv) {
  if (argc < 3) {
    fwprintf(stderr, L"uso: aurora_inject <pid> <dll>\n");
    return 1;
  }
  DWORD pid = (DWORD)wcstoul(argv[1], nullptr, 10);
  const wchar_t* dll = argv[2];
  if (!pid || GetFileAttributesW(dll) == INVALID_FILE_ATTRIBUTES) return 1;

  HANDLE p = OpenProcess(PROCESS_CREATE_THREAD | PROCESS_QUERY_INFORMATION | PROCESS_VM_OPERATION | PROCESS_VM_WRITE |
                           PROCESS_VM_READ,
                         FALSE, pid);
  if (!p) return GetLastError() == ERROR_ACCESS_DENIED ? 3 : 2;

  BOOL selfWow = FALSE, targetWow = FALSE;
  IsWow64Process(GetCurrentProcess(), &selfWow);
  IsWow64Process(p, &targetWow);
  if (selfWow != targetWow) {
    CloseHandle(p);
    return 6;
  }

  SIZE_T bytes = (wcslen(dll) + 1) * sizeof(wchar_t);
  void* mem = VirtualAllocEx(p, nullptr, bytes, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
  if (!mem || !WriteProcessMemory(p, mem, dll, bytes, nullptr)) {
    if (mem) VirtualFreeEx(p, mem, 0, MEM_RELEASE);
    CloseHandle(p);
    return 7;
  }
  // kernel32 está en la misma dirección en todos los procesos del mismo tipo
  LPTHREAD_START_ROUTINE load = (LPTHREAD_START_ROUTINE)(void*)GetProcAddress(GetModuleHandleW(L"kernel32.dll"), "LoadLibraryW");
  HANDLE t = CreateRemoteThread(p, nullptr, 0, load, mem, 0, nullptr);
  if (!t) {
    VirtualFreeEx(p, mem, 0, MEM_RELEASE);
    CloseHandle(p);
    return 4;
  }
  DWORD code = 0;
  bool finished = WaitForSingleObject(t, 20000) == WAIT_OBJECT_0;
  GetExitCodeThread(t, &code);
  CloseHandle(t);
  if (finished) VirtualFreeEx(p, mem, 0, MEM_RELEASE);
  CloseHandle(p);
  return code ? 0 : 5;
}
