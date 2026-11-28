// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Bare SDL, no toolkit — but drawing a realistic per-frame workload: many
// blended rects, clip-rect changes, and a handful of cached textures blitted
// repeatedly (never recreated). If this grows the driver's mapping the way
// mullion does, the growth belongs to the driver, not to the toolkit.
#include <SDL3/SDL.h>

int main(void) {
  SDL_Init(SDL_INIT_VIDEO);
  SDL_Window *w; SDL_Renderer *r;
  SDL_CreateWindowAndRenderer("floor-busy", 760, 560, SDL_WINDOW_RESIZABLE, &w, &r);

  // Eight textures, created once, blitted every frame — the text cache's steady state.
  SDL_Texture *tex[8];
  for (int i = 0; i < 8; i++) {
    SDL_Surface *s = SDL_CreateSurface(120 + i * 20, 22, SDL_PIXELFORMAT_RGBA32);
    SDL_FillSurfaceRect(s, NULL, 0x80406080u);
    tex[i] = SDL_CreateTextureFromSurface(r, s);
    SDL_DestroySurface(s);
  }

  for (;;) {
    SDL_Event e;
    while (SDL_PollEvent(&e)) if (e.type == SDL_EVENT_QUIT) { SDL_Quit(); return 0; }
    int W = 0, H = 0;
    SDL_GetCurrentRenderOutputSize(r, &W, &H);
    SDL_SetRenderDrawColor(r, 246, 246, 248, 255);
    SDL_RenderClear(r);
    SDL_SetRenderDrawBlendMode(r, SDL_BLENDMODE_BLEND);
    for (int row = 0; row < 24; row++) {
      SDL_Rect clip = { 8, 8 + row * 26, W - 16 > 0 ? W - 16 : 1, 24 };
      SDL_SetRenderClipRect(r, &clip);           // clip change per row
      SDL_FRect bg = { 10.f, 10.f + row * 26.f, (float)(W - 20), 22.f };
      SDL_SetRenderDrawColor(r, 255, 255, 255, 230);
      SDL_RenderFillRect(r, &bg);
      for (int k = 0; k < 3; k++) {              // a few more blended rects
        SDL_FRect b = { 14.f + k * 40.f, 12.f + row * 26.f, 30.f, 18.f };
        SDL_SetRenderDrawColor(r, 64, 96, 220, 180);
        SDL_RenderFillRect(r, &b);
      }
      SDL_FRect dst = { 160.f, 11.f + row * 26.f, 140.f, 20.f };
      SDL_RenderTexture(r, tex[row % 8], NULL, &dst);
    }
    SDL_SetRenderClipRect(r, NULL);
    SDL_RenderPresent(r);
    SDL_Delay(8);
  }
}
