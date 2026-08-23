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
