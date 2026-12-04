// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { GlobeData } from 'globe-map';

const colors = ['#ef476f', '#06d6a0', '#118ab2', '#ffd166', '#9c6ade'];
export const registerSymbols = async (data: GlobeData) => {
  const bitmap = (draw: (ctx: CanvasRenderingContext2D) => void) => {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d')!;
    draw(ctx);
    return ctx.getImageData(0, 0, 64, 64);
  };
  const arrows = await Promise.all(
    colors.map(
      async (color, index) =>
        await Promise.all(
          ['plain', 'border', 'selected'].map(
            async (kind) =>
              await data.addIcon({
                id: 'arrow-' + index + '-' + kind,
                image: bitmap((c) => {
                  c.beginPath();
                  c.moveTo(32, 3);
                  c.lineTo(60, 59);
                  c.lineTo(32, 46);
                  c.lineTo(4, 59);
                  c.closePath();
                  c.fillStyle = color;
                  c.fill();
                  c.strokeStyle =
                    kind === 'selected'
                      ? '#fff25b'
                      : kind === 'border'
                        ? '#191d28'
                        : '#ffffff';
                  c.lineWidth = kind === 'plain' ? 1 : 5;
                  c.stroke();
                }),
              })
          )
        )
    )
  );
  const marker = await data.addIcon({
    id: 'companion',
    image: bitmap((c) => {
      c.fillStyle = '#143a48';
      c.fillRect(1, 6, 62, 52);
      c.strokeStyle = '#66f4d0';
      c.lineWidth = 4;
      c.strokeRect(2, 7, 60, 50);
    }),
  });
  const digits = await Promise.all(
    Array.from(
      { length: 10 },
      async (_, i) =>
        await data.addIcon({
          id: 'digit-' + i,
          image: bitmap((c) => {
            c.font = 'bold 60px sans-serif';
            c.fillStyle = 'white';
            c.textAlign = 'center';
            c.textBaseline = 'middle';
            c.fillText(String(i), 32, 33);
          }),
        })
    )
  );
  return { arrows, marker, digits };
};
