// Barra dentro del juego: OpenGL.
//
// Engancha SwapBuffers (gdi32) y wglSwapBuffers / wglSwapLayerBuffers (opengl32).
// Para no tocar el estado del juego, la barra se dibuja con un contexto de OpenGL
// propio sobre la misma ventana (mismo formato de píxel) y luego se devuelve el
// contexto del juego. Solo se cambia de contexto mientras la barra está abierta.
// Todas las funciones de OpenGL se sacan de opengl32.dll del juego (la DLL no la carga).

#include "overlay.h"

#include <stdlib.h>
#include <string.h>

namespace {

typedef unsigned int GLenum;
typedef unsigned int GLuint;
typedef int GLint;
typedef int GLsizei;
typedef float GLfloat;
typedef double GLdouble;
typedef unsigned char GLboolean;
typedef unsigned int GLbitfield;

const GLenum GL_TEXTURE_2D = 0x0DE1, GL_BLEND = 0x0BE2, GL_DEPTH_TEST = 0x0B71, GL_CULL_FACE = 0x0B44,
             GL_SCISSOR_TEST = 0x0C11, GL_STENCIL_TEST = 0x0B90, GL_ALPHA_TEST = 0x0BC0, GL_LIGHTING = 0x0B50,
             GL_FOG = 0x0B60, GL_ONE = 1, GL_ONE_MINUS_SRC_ALPHA = 0x0303, GL_PROJECTION = 0x1701,
             GL_MODELVIEW = 0x1700, GL_TEXTURE = 0x1702, GL_QUADS = 0x0007, GL_RGBA = 0x1908, GL_RGBA8 = 0x8058,
             GL_BGRA = 0x80E1, GL_UNSIGNED_BYTE = 0x1401, GL_TEXTURE_MIN_FILTER = 0x2801,
             GL_TEXTURE_MAG_FILTER = 0x2800, GL_LINEAR = 0x2601, GL_NEAREST = 0x2600, GL_TEXTURE_WRAP_S = 0x2802,
             GL_TEXTURE_WRAP_T = 0x2803, GL_CLAMP = 0x2900, GL_CLAMP_TO_EDGE = 0x812F, GL_UNPACK_ROW_LENGTH = 0x0CF2,
             GL_UNPACK_SKIP_PIXELS = 0x0CF4, GL_UNPACK_SKIP_ROWS = 0x0CF3, GL_UNPACK_ALIGNMENT = 0x0CF5,
             GL_MAX_TEXTURE_SIZE = 0x0D33, GL_VERSION = 0x1F02, GL_EXTENSIONS = 0x1F03, GL_TEXTURE_ENV = 0x2300,
             GL_TEXTURE_ENV_MODE = 0x2200, GL_REPLACE = 0x1E01, GL_BACK = 0x0405, GL_FRAMEBUFFER_SRGB = 0x8DB9,
             GL_COLOR_LOGIC_OP = 0x0BF2, GL_DITHER = 0x0BD0;

struct Gl {
  HGLRC(WINAPI* CreateContext)(HDC);
  BOOL(WINAPI* DeleteContext)(HGLRC);
  BOOL(WINAPI* MakeCurrent)(HDC, HGLRC);
  HGLRC(WINAPI* GetCurrentContext)();
  HDC(WINAPI* GetCurrentDC)();
  void(WINAPI* Viewport)(GLint, GLint, GLsizei, GLsizei);
  void(WINAPI* MatrixMode)(GLenum);
  void(WINAPI* LoadIdentity)();
  void(WINAPI* Ortho)(GLdouble, GLdouble, GLdouble, GLdouble, GLdouble, GLdouble);
  void(WINAPI* Enable)(GLenum);
  void(WINAPI* Disable)(GLenum);
  void(WINAPI* BlendFunc)(GLenum, GLenum);
  void(WINAPI* GenTextures)(GLsizei, GLuint*);
  void(WINAPI* DeleteTextures)(GLsizei, const GLuint*);
  void(WINAPI* BindTexture)(GLenum, GLuint);
  void(WINAPI* TexParameteri)(GLenum, GLenum, GLint);
  void(WINAPI* TexImage2D)(GLenum, GLint, GLint, GLsizei, GLsizei, GLint, GLenum, GLenum, const void*);
  void(WINAPI* TexSubImage2D)(GLenum, GLint, GLint, GLint, GLsizei, GLsizei, GLenum, GLenum, const void*);
  void(WINAPI* PixelStorei)(GLenum, GLint);
  void(WINAPI* TexEnvi)(GLenum, GLenum, GLint);
  void(WINAPI* Begin)(GLenum);
  void(WINAPI* End)();
  void(WINAPI* TexCoord2f)(GLfloat, GLfloat);
  void(WINAPI* Vertex2f)(GLfloat, GLfloat);
  void(WINAPI* Color4f)(GLfloat, GLfloat, GLfloat, GLfloat);
  void(WINAPI* GetIntegerv)(GLenum, GLint*);
  const unsigned char*(WINAPI* GetString)(GLenum);
  void(WINAPI* DrawBuffer)(GLenum);
  void(WINAPI* Flush)();
} gl;
bool g_glReady = false;

typedef BOOL(WINAPI* SwapFn)(HDC);
typedef BOOL(WINAPI* SwapLayerFn)(HDC, UINT);
SwapFn g_oSwapBuffers = nullptr;   // gdi32
SwapFn g_oWglSwapBuffers = nullptr; // opengl32
SwapLayerFn g_oWglSwapLayer = nullptr;

bool loadGl() {
  if (g_glReady) return true;
  HMODULE m = GetModuleHandleW(L"opengl32.dll");
  if (!m) return false;
#define GLF(name, sym) if (!(gl.name = reinterpret_cast<decltype(gl.name)>((void*)GetProcAddress(m, sym)))) return false;
  GLF(CreateContext, "wglCreateContext") GLF(DeleteContext, "wglDeleteContext") GLF(MakeCurrent, "wglMakeCurrent")
  GLF(GetCurrentContext, "wglGetCurrentContext") GLF(GetCurrentDC, "wglGetCurrentDC") GLF(Viewport, "glViewport")
  GLF(MatrixMode, "glMatrixMode") GLF(LoadIdentity, "glLoadIdentity") GLF(Ortho, "glOrtho") GLF(Enable, "glEnable")
  GLF(Disable, "glDisable") GLF(BlendFunc, "glBlendFunc") GLF(GenTextures, "glGenTextures")
  GLF(DeleteTextures, "glDeleteTextures") GLF(BindTexture, "glBindTexture") GLF(TexParameteri, "glTexParameteri")
  GLF(TexImage2D, "glTexImage2D") GLF(TexSubImage2D, "glTexSubImage2D") GLF(PixelStorei, "glPixelStorei")
  GLF(TexEnvi, "glTexEnvi") GLF(Begin, "glBegin") GLF(End, "glEnd") GLF(TexCoord2f, "glTexCoord2f")
  GLF(Vertex2f, "glVertex2f") GLF(Color4f, "glColor4f") GLF(GetIntegerv, "glGetIntegerv") GLF(GetString, "glGetString")
  GLF(DrawBuffer, "glDrawBuffer") GLF(Flush, "glFlush")
#undef GLF
  g_glReady = true;
  return true;
}

// La barra se sube en trozos (tiles) para valer también con OpenGL 1.1 (texturas
// potencia de 2 y de 1024 como mucho). Con OpenGL moderno es un solo trozo.
const int kMaxTiles = 64;

struct Renderer {
  HDC dc = nullptr;
  int pixelFormat = 0;
  HGLRC ctx = nullptr;
  bool modern = false; // texturas de cualquier tamaño y GL_CLAMP_TO_EDGE
  GLint maxTex = 1024;
  GLuint tex[kMaxTiles] = {};
  int tileSize = 0, tilesX = 0, tilesY = 0;
  uint8_t* pixels = nullptr; // copia del fotograma (w * h * 4)
  size_t pixelsCap = 0;
  uint32_t frameW = 0, frameH = 0, lastSeq = 0xFFFFFFFFu;
  uint32_t copyW = 0;           // ancho del fotograma que se está copiando
  uint32_t texFrameW = 0, texFrameH = 0; // tamaño del fotograma para el que están hechas las texturas
  bool hasFrame = false, dirty = false, broken = false;
} R;

// nuestro contexto, para la ventana del juego (se rehace si cambia la ventana o su formato)
bool ensureContext(HDC dc) {
  int pf = GetPixelFormat(dc);
  if (R.ctx && R.dc == dc && R.pixelFormat == pf) return true;
  if (R.ctx) {
    // las texturas eran del contexto viejo
    gl.DeleteContext(R.ctx);
    R.ctx = nullptr;
    for (auto& t : R.tex) t = 0;
    R.tilesX = R.tilesY = 0;
    R.texFrameW = R.texFrameH = 0;
    R.dirty = R.hasFrame;
  }
  R.dc = dc;
  R.pixelFormat = pf;
  R.broken = false;
  if (!pf) return false;
  R.ctx = gl.CreateContext(dc);
  return R.ctx != nullptr;
}

int prepareFrame(void*, uint32_t w, uint32_t h) {
  size_t need = (size_t)w * h * 4;
  if (need > R.pixelsCap) {
    uint8_t* p = (uint8_t*)realloc(R.pixels, need);
    if (!p) return 0;
    R.pixels = p;
    R.pixelsCap = need;
  }
  R.copyW = w;
  (void)h;
  return 1;
}

void copyRow(void*, uint32_t row, const uint8_t* src, uint32_t bytes) {
  memcpy(R.pixels + (size_t)row * R.copyW * 4, src, bytes);
}

void setupTextures() {
  int ts = R.modern ? (int)(R.frameW > R.frameH ? R.frameW : R.frameH) : 512;
  if (ts > R.maxTex) ts = R.maxTex;
  int tx = (int)((R.frameW + ts - 1) / ts), ty = (int)((R.frameH + ts - 1) / ts);
  if (tx * ty > kMaxTiles) { ts = R.maxTex; tx = (int)((R.frameW + ts - 1) / ts); ty = (int)((R.frameH + ts - 1) / ts); }
  if (tx * ty > kMaxTiles) { R.broken = true; return; }
  if (ts == R.tileSize && tx == R.tilesX && ty == R.tilesY && R.tex[0] && R.texFrameW == R.frameW && R.texFrameH == R.frameH)
    return;
  int old = R.tilesX * R.tilesY;
  if (old && R.tex[0]) gl.DeleteTextures(old, R.tex);
  for (auto& t : R.tex) t = 0;
  R.tileSize = ts;
  R.texFrameW = R.frameW;
  R.texFrameH = R.frameH;
  R.tilesX = tx;
  R.tilesY = ty;
  gl.GenTextures(tx * ty, R.tex);
  for (int i = 0; i < tx * ty; i++) {
    gl.BindTexture(GL_TEXTURE_2D, R.tex[i]);
    // con OpenGL 1.1 se usa "más cercano": así no se notan las juntas entre trozos
    gl.TexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, R.modern ? GL_LINEAR : GL_NEAREST);
    gl.TexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, R.modern ? GL_LINEAR : GL_NEAREST);
    gl.TexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, R.modern ? GL_CLAMP_TO_EDGE : GL_CLAMP);
    gl.TexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, R.modern ? GL_CLAMP_TO_EDGE : GL_CLAMP);
    int w = R.modern ? (int)(i % tx == tx - 1 ? R.frameW - (tx - 1) * ts : ts) : ts;
    int h = R.modern ? (int)(i / tx == ty - 1 ? R.frameH - (ty - 1) * ts : ts) : ts;
    gl.TexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, w, h, 0, GL_BGRA, GL_UNSIGNED_BYTE, nullptr);
  }
}

void uploadTiles() {
  gl.PixelStorei(GL_UNPACK_ALIGNMENT, 4);
  gl.PixelStorei(GL_UNPACK_ROW_LENGTH, (GLint)R.frameW);
  for (int ty = 0; ty < R.tilesY; ty++) {
    for (int tx = 0; tx < R.tilesX; tx++) {
      int x = tx * R.tileSize, y = ty * R.tileSize;
      int w = (int)R.frameW - x, h = (int)R.frameH - y;
      if (w > R.tileSize) w = R.tileSize;
      if (h > R.tileSize) h = R.tileSize;
      gl.BindTexture(GL_TEXTURE_2D, R.tex[ty * R.tilesX + tx]);
      gl.PixelStorei(GL_UNPACK_SKIP_PIXELS, x);
      gl.PixelStorei(GL_UNPACK_SKIP_ROWS, y);
      gl.TexSubImage2D(GL_TEXTURE_2D, 0, 0, 0, w, h, GL_BGRA, GL_UNSIGNED_BYTE, R.pixels);
    }
  }
  gl.PixelStorei(GL_UNPACK_ROW_LENGTH, 0);
  gl.PixelStorei(GL_UNPACK_SKIP_PIXELS, 0);
  gl.PixelStorei(GL_UNPACK_SKIP_ROWS, 0);
}

void detectCaps() {
  const char* ver = (const char*)gl.GetString(GL_VERSION);
  const char* ext = (const char*)gl.GetString(GL_EXTENSIONS);
  int major = ver ? atoi(ver) : 1;
  R.modern = major >= 2 || (ext && strstr(ext, "GL_ARB_texture_non_power_of_two"));
  R.maxTex = 1024;
  gl.GetIntegerv(GL_MAX_TEXTURE_SIZE, &R.maxTex);
  if (R.maxTex < 64) R.maxTex = 64;
  if (!R.modern && R.maxTex > 1024) R.maxTex = 1024;
}

void draw(HDC dc) {
  AuroraShm* s = aurora_shm();
  if (!s || !dc || !loadGl()) return;
  HGLRC gameCtx = gl.GetCurrentContext();
  if (!gameCtx) return; // no es un juego OpenGL (o no dibuja en este hilo)
  HWND hwnd = WindowFromDC(dc);
  RECT rc;
  if (!hwnd || !GetClientRect(hwnd, &rc)) return;
  uint32_t bw = (uint32_t)(rc.right - rc.left), bh = (uint32_t)(rc.bottom - rc.top);
  if (!aurora_target_ok(bw, bh)) return;
  aurora_heartbeat(s, AURORA_API_OPENGL, bw, bh, (uint32_t)GetPixelFormat(dc));
  if (!aurora_visible(s)) return;

  uint32_t w = 0, h = 0;
  if (aurora_read_frame(s, &R.lastSeq, &w, &h, prepareFrame, copyRow, nullptr)) {
    R.frameW = w;
    R.frameH = h;
    R.hasFrame = true;
    R.dirty = true;
  }
  if (!R.hasFrame) return;

  HDC gameDc = gl.GetCurrentDC();
  bool fresh = !R.ctx || R.dc != dc || R.pixelFormat != GetPixelFormat(dc);
  if (!ensureContext(dc)) { s->error = AURORA_ERR_SHADER; return; }
  if (!gl.MakeCurrent(dc, R.ctx)) { s->error = AURORA_ERR_SHADER; gl.MakeCurrent(gameDc, gameCtx); return; }
  if (fresh) detectCaps();

  if (R.dirty || !R.tex[0]) {
    setupTextures();
    if (!R.broken) uploadTiles();
    R.dirty = false;
  }
  if (!R.broken) {
    gl.DrawBuffer(GL_BACK);
    gl.Viewport(0, 0, (GLsizei)bw, (GLsizei)bh);
    gl.MatrixMode(GL_PROJECTION);
    gl.LoadIdentity();
    gl.Ortho(0, bw, bh, 0, -1, 1);
    gl.MatrixMode(GL_MODELVIEW);
    gl.LoadIdentity();
    gl.Disable(GL_DEPTH_TEST);
    gl.Disable(GL_CULL_FACE);
    gl.Disable(GL_SCISSOR_TEST);
    gl.Disable(GL_STENCIL_TEST);
    gl.Disable(GL_ALPHA_TEST);
    gl.Disable(GL_LIGHTING);
    gl.Disable(GL_FOG);
    gl.Disable(GL_COLOR_LOGIC_OP);
    gl.Disable(GL_DITHER);
    gl.Enable(GL_TEXTURE_2D);
    gl.Enable(GL_BLEND);
    gl.BlendFunc(GL_ONE, GL_ONE_MINUS_SRC_ALPHA); // alfa premultiplicado
    gl.TexEnvi(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_REPLACE);
    gl.Color4f(1, 1, 1, 1);
    float k = (float)bh / (float)R.frameH; // la barra ocupa todo el alto
    float pw = aurora_panel_width(bw, bh, R.frameW, R.frameH);
    for (int ty = 0; ty < R.tilesY; ty++) {
      for (int tx = 0; tx < R.tilesX; tx++) {
        int x = tx * R.tileSize, y = ty * R.tileSize;
        int tw = (int)R.frameW - x, th = (int)R.frameH - y;
        if (tw > R.tileSize) tw = R.tileSize;
        if (th > R.tileSize) th = R.tileSize;
        float texW = R.modern ? (float)tw : (float)R.tileSize, texH = R.modern ? (float)th : (float)R.tileSize;
        float u = tw / texW, v = th / texH;
        float x0 = x * k, y0 = y * k, x1 = (x + tw) * k, y1 = (y + th) * k;
        if (x0 >= pw) continue;
        if (x1 > pw) { u *= (pw - x0) / (x1 - x0); x1 = pw; }
        gl.BindTexture(GL_TEXTURE_2D, R.tex[ty * R.tilesX + tx]);
        gl.Begin(GL_QUADS);
        gl.TexCoord2f(0, 0); gl.Vertex2f(x0, y0);
        gl.TexCoord2f(u, 0); gl.Vertex2f(x1, y0);
        gl.TexCoord2f(u, v); gl.Vertex2f(x1, y1);
        gl.TexCoord2f(0, v); gl.Vertex2f(x0, y1);
        gl.End();
      }
    }
    gl.Flush();
    s->drawnSeq = R.lastSeq;
    s->error = AURORA_ERR_NONE;
  } else {
    s->error = AURORA_ERR_SHADER;
  }
  gl.MakeCurrent(gameDc ? gameDc : dc, gameCtx);
}

BOOL WINAPI hkSwapBuffers(HDC dc) {
  AuroraReentry g;
  if (g.outer) draw(dc);
  return g_oSwapBuffers(dc);
}

BOOL WINAPI hkWglSwapBuffers(HDC dc) {
  AuroraReentry g;
  if (g.outer) draw(dc);
  return g_oWglSwapBuffers(dc);
}

BOOL WINAPI hkWglSwapLayer(HDC dc, UINT planes) {
  AuroraReentry g;
  if (g.outer && (planes & 1u /* WGL_SWAP_MAIN_PLANE */)) draw(dc);
  return g_oWglSwapLayer(dc, planes);
}

} // namespace

bool aurora_gl_install(AuroraShm* s) {
  HMODULE ogl = GetModuleHandleW(L"opengl32.dll");
  HMODULE gdi = GetModuleHandleW(L"gdi32.dll");
  if (!ogl) return false;
  bool ok = false;
  ok |= aurora_hook((void*)GetProcAddress(ogl, "wglSwapBuffers"), (void*)&hkWglSwapBuffers, (void**)&g_oWglSwapBuffers);
  aurora_hook((void*)GetProcAddress(ogl, "wglSwapLayerBuffers"), (void*)&hkWglSwapLayer, (void**)&g_oWglSwapLayer);
  if (gdi) ok |= aurora_hook((void*)GetProcAddress(gdi, "SwapBuffers"), (void*)&hkSwapBuffers, (void**)&g_oSwapBuffers);
  if (ok) aurora_add_hooks(s, AURORA_HOOK_OPENGL);
  else aurora_error(s, AURORA_ERR_HOOK);
  return true;
}
