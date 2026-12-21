// Mientras la barra está abierta dentro del juego, el juego deja de recibir el
// mando (XInput): así al moverte por la barra no saltas ni disparas en la partida.
#pragma once

// Empieza a vigilar las DLL de XInput del juego (las engancha en cuanto aparecen).
// Requiere MH_Initialize() hecho antes.
void aurora_input_block_start(void);
