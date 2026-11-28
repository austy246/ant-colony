/**
 * Fine pixels per art pixel. The simulation stays on the terrain.w x terrain.h art grid; everything that is drawn
 * (terrain, props, prey, queen, ants) lives on a grid FINE times finer, so one fine pixel is a quarter of an art pixel
 * (1 screen pixel at the default zoom 4, the same size as one worker-ant pixel).
 */
export const FINE = 4;
