// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

const packetColumnBits = 11;
/** Maximum texels per packet row. Shorter packets fit in a single row. */
export const vectorPacketRowWidth = 1 << packetColumnBits;

const cellsPerAxis = 4;
const cellPadding = 0.25;
/** Minimum packet length for which the line shader uses a cell directory. */
export const lineCellThreshold = 8;

/** Finds a contiguous interval in the original packet for each padded tile cell.
 * @param packet Native line rows, each containing 16 floats.
 * @returns Pairs of first and exclusive last segment indices in row-major cell order. */
export const lineCellRanges = (
  packet: Float32Array
): Int32Array<ArrayBuffer> => {
  const ranges = new Int32Array(cellsPerAxis * cellsPerAxis * 2);
  // Include both owners of an exact boundary and the shader's last float rounding.
  const pad = cellPadding + 0.000001;
  for (let offset = 0; offset < packet.length; offset += 16) {
    const ax = packet[offset],
      ay = packet[offset + 1],
      bx = packet[offset + 2],
      by = packet[offset + 3];
    const left = Math.max(
        0,
        Math.floor((Math.min(ax, bx) - pad) * cellsPerAxis)
      ),
      right = Math.min(
        cellsPerAxis - 1,
        Math.floor((Math.max(ax, bx) + pad) * cellsPerAxis)
      ),
      top = Math.max(0, Math.floor((Math.min(ay, by) - pad) * cellsPerAxis)),
      bottom = Math.min(
        cellsPerAxis - 1,
        Math.floor((Math.max(ay, by) + pad) * cellsPerAxis)
      );
    for (let y = top; y <= bottom; y++)
      for (let x = left; x <= right; x++) {
        const cell = 2 * (y * cellsPerAxis + x);
        if (!ranges[cell + 1]) ranges[cell] = offset / 16;
        ranges[cell + 1] = offset / 16 + 1;
      }
  }
  return ranges;
};

/** Coverage of native vector packets in the shared ground/shell fragment program. */
export const vectorFragment = `uniform highp sampler2D primitives;
uniform int count, fillPass, physical, cap, joinStyle, projected;
uniform float width, pixelRatio, metersPerPixel;
uniform vec2 dash;
uniform vec4 paint;
uniform vec2 tile;
uniform bool clipToTile;
uniform vec4 clipBounds;
uniform ivec2 lineCells[${cellsPerAxis * cellsPerAxis}];
float cross2(vec2 a, vec2 b) { return a.x*b.y-a.y*b.x; }
float side(vec2 a,vec2 b,vec2 p) { vec2 d=b-a; return cross2(d,p-a)/max(length(d),1e-12); }
float triangle(vec2 a,vec2 b,vec2 c,vec2 p) {
  float turn=cross2(b-a,c-a);
  if (turn==0.) return -1e20;
  float s=sign(turn);
  return min(s*side(a,b,p),min(s*side(b,c,p),s*side(c,a,p)));
}
vec4 readRow(int n) {
  // A short packet uses only row zero; every multirow packet has the full stride.
  return texelFetch(primitives,ivec2(n & ${vectorPacketRowWidth - 1},n >> ${packetColumnBits}),0);
}
void drawVector() {
  vec2 position=vectorUV;
  float latitude=tile.x-position.y*tile.y;
  if(projected!=0) {
    // Factor the difference between the tile north and this point before
    // projecting. Subtracting two global floats loses local detail at zoom 22.
    float north=radians(clamp(tile.x,-89.9,89.9));
    float span=radians(tile.y);
    float delta=tile.x<=89.9 && latitude>=-89.9 ? position.y*span
      : north-radians(clamp(latitude,-89.9,89.9));
    float h=delta*.5;
    float s=abs(h)<.001 ? h*(1.-h*h/6.) : sin(h);
    float diff=2.*cos(north-h)*s/(cos(north)*cos(north-delta));
    position.y=(abs(diff)<.01 ? diff*(1.-diff*diff/6.) : asinh(diff))/span;
  }
#ifdef GM_MULTISAMPLED
  // Evaluate the screen metric at pixel centers. On an oblique triangle,
  // a difference of subpixel samples can change the apparent width at its edge.
  vec2 centerUV=interpolateAtOffset(uv,vec2(0.));
  vec2 dx=dFdx(centerUV), dy=dFdy(centerUV);
#else
  vec2 dx=dFdx(vectorUV), dy=dFdy(vectorUV);
#endif
  // Share one half-open geographic boundary between adjoining XYZ tiles.
  // Test the ground sample after derivatives, so strokes retain their full joins and caps.
  if(clipToTile && (any(lessThan(vectorUV,clipBounds.xy)) || any(greaterThanEqual(vectorUV,clipBounds.zw)))) discard;
  if(projected!=0) {float c=max(cos(radians(latitude)),1e-5);dx.y/=c;dy.y/=c;}
  float det=cross2(dx,dy);
  if(abs(det)<1e-30) discard;
  mat2 screen=mat2(dy.y,-dx.y,-dy.x,dx.x)/det;
  float meters=tile.y*111319.4908;
  float scale=cos(radians(latitude));
  mat2 metric=physical!=0 ? mat2(meters*scale,0.,0.,meters*(projected!=0 ? scale : 1.)) : screen;
  float r=width*.5*(physical!=0 ? 1. : pixelRatio);
  float aa=physical!=0 ? max(length(metric*dx),length(metric*dy)) : 1.;
  vec2 padding=vec2(0.);
  if(fillPass==0) {
    float reach=(joinStyle==2 ? 4. : 1.5)*r+aa;
    padding=physical==0 ? reach*(abs(dx)+abs(dy))
      : reach/max(abs(vec2(metric[0].x,metric[1].y)),vec2(1e-12));
  }
  float coverage=0.;
  ivec2 range=ivec2(0,count);
  if(fillPass==0 && count>=${lineCellThreshold} && all(lessThanEqual(padding,vec2(${cellPadding})))
     && all(greaterThanEqual(position,vec2(0.))) && all(lessThanEqual(position,vec2(1.)))) {
    ivec2 cell=min(ivec2(position*${cellsPerAxis}.),ivec2(${cellsPerAxis - 1}));
    range=lineCells[cell.y*${cellsPerAxis}+cell.x];
  }
  for(int cursor=range.x;cursor<range.y;) {
    int i=cursor;
    vec4 box=readRow(4*i+3);
    if(any(lessThan(position,box.xy-padding)) || any(greaterThan(position,box.zw+padding))) {
      cursor+=i==0 ? count : (i & -i);
      continue;
    }
    cursor++;
    vec4 ab=readRow(4*i), cd=readRow(4*i+1);
    if(fillPass!=0) {
      if(triangle(ab.xy,ab.zw,cd.xy,position)>=0.) {coverage=1.;break;}
      continue;
    }
    vec2 a=metric*(ab.xy-position), b=metric*(ab.zw-position);
    vec2 delta=b-a;
    float len=length(delta);
    if(len==0.) continue;
    vec2 tangent=delta/len;
    float t=dot(-a,tangent);
    vec2 ends=readRow(4*i+2).xy;
    float left=cap==2 && ends.x>0. ? -r : 0.;
    float right=cap==2 && ends.y>0. ? len+r : len;
    float inside=min(r-abs(cross2(tangent,-a)),min(t-left,right-t));
    if(cap==0 && ends.x>0.) inside=max(inside,r-length(a));
    if(ends.y>0.) {
      if(cap==0) inside=max(inside,r-length(b));
    } else if(ends.y==0. && joinStyle==0) inside=max(inside,r-length(b));
    else if(ends.y==0.) {
      vec2 next=normalize(metric*(cd.zw-ab.zw));
      float turn=cross2(tangent,next);
      if(abs(turn)>1e-6) {
        vec2 outer=b+sign(turn)*r*vec2(tangent.y,-tangent.x);
        vec2 end=b+sign(turn)*r*vec2(next.y,-next.x);
        inside=max(inside,triangle(b,outer,end,vec2(0)));
        vec2 intersection=outer+tangent*cross2(end-outer,next)/turn;
        if(joinStyle==2 && distance(intersection,b)<=4.*r)
          inside=max(inside,triangle(outer,intersection,end,vec2(0)));
      }
    }
    if(dash.x>0. && cd.y>0.) {
      float unit=width*(physical!=0 ? 1. : metersPerPixel);
      float ink=dash.x*unit, cycle=ink+dash.y*unit;
      float fraction=clamp(t/len,0.,1.), edgeScale=len/cd.y;
      float halfStep=(ab.y-ab.w)*radians(tile.y)*.5;
      if(projected!=0 && abs(halfStep)>.00001) {
        // On a straight Mercator segment, ground distance is proportional
        // to the change in latitude. The half-angle form avoids subtracting
        // nearly equal global latitudes at close zoom.
        float start=asinh(tan(radians(clamp(tile.x,-89.9,89.9))))-ab.y*radians(tile.y);
        float part=halfStep*fraction;
        float wholeAngle=atan(sinh(halfStep)/cosh(start+halfStep));
        float partAngle=atan(sinh(part)/cosh(start+part));
        fraction=partAngle/wholeAngle;
        edgeScale*=wholeAngle*cosh(start+2.*part)/halfStep;
      }
      float phase=mod(mod(cd.x,cycle)+fraction*cd.y,cycle);
      float edge=phase<=ink ? min(phase,ink-phase) : -min(phase-ink,cycle-phase);
      inside=min(inside,edge*edgeScale);
    }
    coverage=max(coverage,clamp(inside/max(aa,.000001)+.5,0.,1.));
    if(coverage==1.) break;
  }
  if(coverage<=0.) discard;
  color=vec4(paint.rgb,paint.a*coverage);
}`;
