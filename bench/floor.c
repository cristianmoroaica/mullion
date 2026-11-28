// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The unavoidable cost of putting an accelerated window on screen, with no
// toolkit above it. Anything mullion measures above this line is mullion's own.
#include <SDL3/SDL.h>

int main(void) {
  SDL_Init(SDL_INIT_VIDEO);
  SDL_Window *w; SDL_Renderer *r;
  SDL_CreateWindowAndRenderer("floor", 760, 560, 0, &w, &r);
  SDL_SetRenderDrawColor(r, 246, 246, 248, 255);
  SDL_RenderClear(r);
  SDL_RenderPresent(r);
  for (;;) {
    SDL_Event e;
    while (SDL_PollEvent(&e)) if (e.type == SDL_EVENT_QUIT) { SDL_Quit(); return 0; }
    SDL_Delay(50);
  }
}
