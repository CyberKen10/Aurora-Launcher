// Prueba: hace de Aurora. Crea la memoria compartida con una barra roja opaca de
// 120x300, la marca como visible y, al terminar, muestra lo que contó el juego.
//   fake_aurora.exe <segundos>
#include "../overlay/shared.h"
#include <stdio.h>
#include <stdlib.h>

int main(int argc, char** argv) {
  HANDLE h = CreateFileMappingW(INVALID_HANDLE_VALUE, NULL, PAGE_READWRITE, 0, AURORA_SHM_SIZE, AURORA_SHM_NAME);
  if (!h) { printf("CreateFileMapping falló %lu\n", GetLastError()); return 1; }
  AuroraShm* s = (AuroraShm*)MapViewOfFile(h, FILE_MAP_ALL_ACCESS, 0, 0, AURORA_SHM_SIZE);
  if (!s) { printf("MapViewOfFile falló %lu\n", GetLastError()); return 1; }
  s->magic = AURORA_SHM_MAGIC;
  s->version = AURORA_SHM_VERSION;
  const uint32_t w = 120, hh = 300;
  s->seq = 1;
  s->width = w; s->height = hh; s->stride = w * 4;
  uint8_t* px = aurora_pixels(s);
  for (uint32_t i = 0; i < w * hh; i++) { px[i * 4] = 0; px[i * 4 + 1] = 0; px[i * 4 + 2] = 255; px[i * 4 + 3] = 255; } // BGRA rojo
  s->seq = 2;
  s->auroraTick = GetTickCount();
  s->blockInput = 1;
  s->visible = 1;
  printf("memoria compartida lista\n");
  fflush(stdout);
  int secs = argc > 1 ? atoi(argv[1]) : 30;
  for (int i = 0; i < secs * 10; i++) { s->auroraTick = GetTickCount(); Sleep(100); }
  printf("juego: pid=%u api=%u error=%u dibujado=%u imagen=%ux%u formato=%u enganches=0x%x mando=%s\n", s->gamePid, s->api,
         s->error, s->drawnSeq, s->backWidth, s->backHeight, s->format, s->hooks,
         s->inputTick && GetTickCount() - s->inputTick < 3000 ? "sí" : "no");
  return 0;
}
