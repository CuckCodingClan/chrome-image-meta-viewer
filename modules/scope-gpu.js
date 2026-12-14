/* Transparent, reusable WebGL trace backend. No DOM insertion or image readback. */
(function (global) {
  'use strict';
  const MAX_SEGMENTS = 300000;
  const MAX_SIZE = 4096;
  let state, unavailable = false;
  const CORNERS = [0,-1,1,-1,0,1,0,1,1,-1,1,1];
  const SEGMENT_FLOATS = 6;
  const vertex = `
    precision highp float;
    attribute vec3 a_rgb, b_rgb;
    attribute vec2 corner;
    uniform vec2 size, xrange, yrange;
    uniform float radius, brightness, waveform;
    varying vec2 local;
    varying vec2 direction;
    varying float segLength;
    varying vec4 color;
    vec2 chroma(vec3 c) {
      return vec2(128.0 + dot(c, vec3(-0.114572,-0.385428,0.5)),
                  128.0 + dot(c, vec3(0.5,-0.454153,-0.045847)));
    }
    vec2 position(vec2 c) {
      return vec2(mix(xrange.x,xrange.y,clamp(c.x/255.0,0.0,1.0)),
                  mix(yrange.x,yrange.y,clamp((255.0-c.y)/255.0,0.0,1.0)));
    }
    void main() {
      vec2 ca=chroma(a_rgb), cb=chroma(b_rgb);
      vec2 p=waveform>0.5 ? a_rgb.xy : position(ca);
      vec2 q=waveform>0.5 ? b_rgb.xy : position(cb), delta=q-p;
      float len=length(delta);
      vec2 tangent=len>0.000001 ? delta/len : vec2(1.0,0.0);
      direction=tangent;
      float pad=radius+0.75;
      local=vec2(mix(-pad,len+pad,corner.x),corner.y*pad);
      segLength=len;
      vec2 xy=p+tangent*local.x+vec2(-tangent.y,tangent.x)*local.y;
      gl_Position=vec4(xy.x/size.x*2.0-1.0,1.0-xy.y/size.y*2.0,0.0,1.0);
      vec2 mid=(ca+cb)*0.5-128.0;
      float chrom=length(mid), sat=clamp(chrom/127.0,0.0,1.0);
      vec3 outColor=vec3(255.0);
      if(sat>0.000001) {
        vec2 n=mid/chrom*127.0;
        vec3 hue=vec3(128.0+1.5748*n.y,128.0-0.1873*n.x-0.4681*n.y,128.0+1.8556*n.x);
        float lo=min(hue.r,min(hue.g,hue.b)), hi=max(hue.r,max(hue.g,hue.b));
        hue=hi-lo>0.000001 ? floor(clamp((hue-lo)*255.0/(hi-lo),0.0,255.0)+0.5) : vec3(255.0);
        outColor=floor(mix(vec3(255.0),hue,pow(sat,0.9))+0.5);
      }
      color=vec4(outColor/255.0,clamp(0.1*brightness,0.04,0.22)*(0.35+0.65*sat));
      if(waveform>0.5) color=vec4(vec3(floor(a_rgb.z/65536.0),mod(floor(a_rgb.z/256.0),256.0),mod(a_rgb.z,256.0))/255.0,clamp(0.11*brightness,0.06,0.28));
    }`;
  const fragment = `
    precision highp float;
    uniform float radius, waveform;
    varying vec2 local;
    varying vec2 direction;
    varying float segLength;
    varying vec4 color;
    void main() {
      // Analytic one-pixel edge coverage, rather than 16 supersamples per
      // fragment. Keep butt caps for waveform and round caps for vectorscope.
      float distanceToCapsule=length(vec2(local.x-clamp(local.x,0.0,segLength),local.y));
      float roundCoverage=clamp(radius+0.5-distanceToCapsule,0.0,1.0);
      float sideCoverage=clamp(radius+0.5-abs(local.y),0.0,1.0);
      float capCoverage=clamp(local.x+0.5,0.0,1.0)*clamp(segLength+0.5-local.x,0.0,1.0);
      float coverage=waveform>0.5 ? sideCoverage*capCoverage : roundCoverage;
      float alpha=color.a*coverage;
      gl_FragColor=vec4(color.rgb*alpha,alpha);
    }`;
  function initialize() {
    const canvas=document.createElement('canvas');
    const gl=canvas.getContext('webgl', { alpha:true, premultipliedAlpha:true,
      antialias:false, depth:false, stencil:false, preserveDrawingBuffer:true });
    if(!gl) { unavailable=true; return null; }
    const s={canvas,gl,lost:false,failed:false,capacity:0,data:null,program:null,buffer:null,
      instanced:null,cornerBuffer:null,expanded:null};
    canvas.addEventListener('webglcontextlost', e=>{e.preventDefault();s.lost=true;});
    canvas.addEventListener('webglcontextrestored', ()=>{
      s.lost=false;s.failed=false;s.program=null;s.buffer=null;s.capacity=0;s.data=null;
      s.instanced=null;s.cornerBuffer=null;s.expanded=null;
    });
    return s;
  }
  function build(s) {
    const gl=s.gl, shaders=[];
    let program;
    try {
      for(const [type,source] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]) {
        const shader=gl.createShader(type); shaders.push(shader);
        gl.shaderSource(shader,source);gl.compileShader(shader);
        if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS)) throw Error('shader');
      }
      program=gl.createProgram();shaders.forEach(shader=>gl.attachShader(program,shader));
      gl.linkProgram(program);
      if(!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error('link');
      s.program=program;s.buffer=gl.createBuffer();s.uniforms={};
      for(const name of ['size','xrange','yrange','radius','brightness','waveform']) s.uniforms[name]=gl.getUniformLocation(program,name);
      s.attributes=['a_rgb','b_rgb','corner'].map(name=>gl.getAttribLocation(program,name));
      // One instance per segment (6 floats) instead of 6 vertices x 8 floats.
      s.instanced=gl.getExtension('ANGLE_instanced_arrays')||null;
      if(s.instanced){
        s.cornerBuffer=gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER,s.cornerBuffer);
        gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(CORNERS),gl.STATIC_DRAW);
      }
    } catch(e) {
      if(program) gl.deleteProgram(program);
      s.failed=true;
    } finally { shaders.forEach(shader=>gl.deleteShader(shader)); }
  }
  // Byte offset of sample row y. rowSlots (from a row-only readback) maps a
  // sample row to its row in the compact buffer; without it rows are dense.
  function rowOffsets(w,h,rowSlots) {
    if(!rowSlots) return null;
    if(rowSlots.length<h) throw Error('rowSlots');
    return y=>rowSlots[y]*w*4;
  }
  function minPixelLength(w,h,rowSlots) {
    if(!rowSlots) return w*h*4;
    let rows=0;for(let y=0;y<h;y++) if(rowSlots[y]>=0) rows=Math.max(rows,rowSlots[y]+1);
    return rows*w*4;
  }
  function ensureCapacity(s,gl,segments) {
    if(segments<=s.capacity) return;
    s.capacity=Math.min(MAX_SEGMENTS,Math.max(segments,s.capacity*2,1024));
    s.data=new Float32Array(s.capacity*SEGMENT_FLOATS);
    s.expanded=null;
    gl.bindBuffer(gl.ARRAY_BUFFER,s.buffer);
    gl.bufferData(gl.ARRAY_BUFFER,s.capacity*SEGMENT_FLOATS*(s.instanced?1:8)*4,gl.DYNAMIC_DRAW);
  }
  // Uploads the compact per-segment data and draws every segment as a quad.
  function drawSegments(s,gl,segments) {
    gl.useProgram(s.program);
    const [aLoc,bLoc,cornerLoc]=s.attributes;
    if(s.instanced){
      const ext=s.instanced;
      gl.bindBuffer(gl.ARRAY_BUFFER,s.buffer);
      gl.bufferSubData(gl.ARRAY_BUFFER,0,s.data.subarray(0,segments*SEGMENT_FLOATS));
      gl.enableVertexAttribArray(aLoc);gl.vertexAttribPointer(aLoc,3,gl.FLOAT,false,24,0);ext.vertexAttribDivisorANGLE(aLoc,1);
      gl.enableVertexAttribArray(bLoc);gl.vertexAttribPointer(bLoc,3,gl.FLOAT,false,24,12);ext.vertexAttribDivisorANGLE(bLoc,1);
      gl.bindBuffer(gl.ARRAY_BUFFER,s.cornerBuffer);
      gl.enableVertexAttribArray(cornerLoc);gl.vertexAttribPointer(cornerLoc,2,gl.FLOAT,false,8,0);ext.vertexAttribDivisorANGLE(cornerLoc,0);
      return {draw:()=>ext.drawArraysInstancedANGLE(gl.TRIANGLES,0,6,segments)};
    }
    // Fallback without instancing: the original 6-vertex x 8-float layout.
    if(!s.expanded||s.expanded.length<s.capacity*48) s.expanded=new Float32Array(s.capacity*48);
    const src=s.data,out=s.expanded;let o=0;
    for(let i=0;i<segments;i++){
      const k=i*SEGMENT_FLOATS;
      for(let v=0;v<6;v++){
        out[o++]=src[k];out[o++]=src[k+1];out[o++]=src[k+2];
        out[o++]=src[k+3];out[o++]=src[k+4];out[o++]=src[k+5];
        out[o++]=CORNERS[v*2];out[o++]=CORNERS[v*2+1];
      }
    }
    gl.bindBuffer(gl.ARRAY_BUFFER,s.buffer);
    gl.bufferSubData(gl.ARRAY_BUFFER,0,out.subarray(0,o));
    s.attributes.forEach((location,i)=>{
      gl.enableVertexAttribArray(location);gl.vertexAttribPointer(location,i===2?2:3,gl.FLOAT,false,32,i*12);
    });
    return {draw:()=>gl.drawArrays(gl.TRIANGLES,0,segments*6)};
  }
  function renderVectorscopeTrace(pixels,w,h,options) {
    try {
      const o=options||{}, {width,height,xMin,xMax,yMin,yMax}=o;
      if(![w,h,width,height].every(v=>Number.isInteger(v)&&v>0)||width>MAX_SIZE||height>MAX_SIZE||
        ![xMin,xMax,yMin,yMax].every(Number.isFinite)||xMax<xMin||yMax<yMin||
        !pixels||pixels.length<minPixelLength(w,h,o.rowSlots)) return null;
      const rowAt=rowOffsets(w,h,o.rowSlots)||(y=>y*w*4);
      const rowStep=Math.max(1,Math.floor(h/80)), xStep=Math.max(1,Math.floor(w/260));
      const segments=Math.ceil(h/rowStep)*Math.max(0,Math.ceil(w/xStep)-1);
      if(segments>MAX_SEGMENTS||unavailable) return null;
      const s=state||(state=initialize());
      if(!s||s.lost||s.gl.isContextLost()||s.failed) return null;
      if(!s.program) build(s);
      if(s.failed) return null;
      const gl=s.gl;
      if(s.canvas.width!==width) s.canvas.width=width;
      if(s.canvas.height!==height) s.canvas.height=height;
      gl.viewport(0,0,width,height);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);
      if(!segments) return s.canvas;
      ensureCapacity(s,gl,segments);
      const d=s.data;
      let offset=0;
      for(let y=0;y<h;y+=rowStep) {
        const row=rowAt(y);
        for(let x=xStep;x<w;x+=xStep) {
          const a=row+(x-xStep)*4,b=row+x*4;
          d[offset++]=pixels[a];d[offset++]=pixels[a+1];d[offset++]=pixels[a+2];
          d[offset++]=pixels[b];d[offset++]=pixels[b+1];d[offset++]=pixels[b+2];
        }
      }
      const batch=drawSegments(s,gl,segments);
      gl.uniform2f(s.uniforms.size,width,height);gl.uniform2f(s.uniforms.xrange,xMin,xMax);gl.uniform2f(s.uniforms.yrange,yMin,yMax);
      gl.uniform1f(s.uniforms.waveform,0);
      gl.uniform1f(s.uniforms.radius,0.45*(Number.isFinite(o.uiScale)?Math.max(0,o.uiScale):1));
      gl.uniform1f(s.uniforms.brightness,Number.isFinite(o.traceBrightness)?o.traceBrightness:1);
      gl.disable(gl.DITHER);
      gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
      batch.draw();
      s.drawCalls=(s.drawCalls||0)+1;
      return gl.isContextLost()?null:s.canvas;
    } catch(e) { if(state) state.failed=true;return null; }
  }
  // Same floor-stepped sampling lattice and nine-tap cross as drawAnalogConnectors.
  // RGB -> HSV -> RGB(value=1) is exactly RGB/max(RGB), including black -> white.
  function renderWaveformTrace(pixels,w,h,options) {
    try {
      const o=options||{}, {width,height,plotLeft,plotWidth}=o;
      if(![w,h,width,height].every(v=>Number.isInteger(v)&&v>0)||width>MAX_SIZE||height>MAX_SIZE||
        ![plotLeft,plotWidth].every(Number.isFinite)||plotWidth<0||!pixels||
        pixels.length<minPixelLength(w,h,o.rowSlots)||unavailable) return null;
      const rowAt=rowOffsets(w,h,o.rowSlots)||(y=>y*w*4);
      const ys=Math.max(1,Math.floor(h/90)),xs=Math.max(1,Math.floor(w/900));
      const rows=Math.ceil(h/ys),cols=Math.ceil(w/xs),segments=rows*Math.max(0,cols-1);
      if(segments>MAX_SEGMENTS) return null;
      const s=state||(state=initialize());
      if(!s||s.lost||s.gl.isContextLost()||s.failed) return null;
      if(!s.program) build(s);
      if(s.failed) return null;
      const gl=s.gl;
      if(s.canvas.width!==width)s.canvas.width=width;
      if(s.canvas.height!==height)s.canvas.height=height;
      gl.viewport(0,0,width,height);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);
      if(!segments)return s.canvas;
      ensureCapacity(s,gl,segments);
      const stride=cols+4,needed=(rows+4)*stride;
      if(!s.luma||s.luma.length<needed)s.luma=new Float64Array(needed);
      const l=s.luma;
      for(let gy=-2;gy<rows+2;gy++)for(let gx=-2;gx<cols+2;gx++){
        const i=rowAt(Math.max(0,Math.min(h-1,gy*ys)))+Math.max(0,Math.min(w-1,gx*xs))*4;
        l[(gy+2)*stride+gx+2]=.2126*pixels[i]+.7152*pixels[i+1]+.0722*pixels[i+2];
      }
      const d=s.data;let offset=0;
      for(let gy=0;gy<rows;gy++){
        const row=rowAt(gy*ys);
        let ax=0,ay=0,prev=0;
        for(let gx=0;gx<cols;gx++){
          const li=(gy+2)*stride+gx+2,base=l[li];
          const blur=(l[li-2]+l[li-1]+l[li+1]+l[li+2]+l[li-2*stride]+l[li-stride]+l[li+stride]+l[li+2*stride]+base)/9;
          const lum=Math.max(0,Math.min(255,base*.5+blur*.5));
          const bx=plotLeft+gx*xs/Math.max(w-1,1)*Math.max(1,plotWidth-1),by=(255-lum)/255*(height-1);
          const i=row+gx*xs*4;
          if(gx){
            const r=Math.round((pixels[prev]+pixels[i])*.5),g=Math.round((pixels[prev+1]+pixels[i+1])*.5),b=Math.round((pixels[prev+2]+pixels[i+2])*.5);
            const max=Math.max(r,g,b),scale=max?255/max:0;
            const packed=max?Math.round(r*scale)*65536+Math.round(g*scale)*256+Math.round(b*scale):16777215;
            d[offset++]=ax;d[offset++]=ay;d[offset++]=packed;
            d[offset++]=bx;d[offset++]=by;d[offset++]=0;
          }
          ax=bx;ay=by;prev=i;
        }
      }
      const batch=drawSegments(s,gl,segments);
      gl.uniform2f(s.uniforms.size,width,height);gl.uniform1f(s.uniforms.waveform,1);
      gl.uniform1f(s.uniforms.radius,Math.max(.75,.75*(Number.isFinite(o.renderScale)?o.renderScale:1))*.5);
      gl.uniform1f(s.uniforms.brightness,Number.isFinite(o.traceBrightness)?o.traceBrightness:1);
      gl.disable(gl.DITHER);gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
      batch.draw();s.drawCalls=(s.drawCalls||0)+1;
      return gl.isContextLost()?null:s.canvas;
    }catch(e){if(state)state.failed=true;return null;}
  }
  function getStatus() {
    const s=state;
    let renderer=null;
    if(s&&!s.lost&&!s.gl.isContextLost()) {
      const ext=s.gl.getExtension('WEBGL_debug_renderer_info');
      renderer=s.gl.getParameter(ext?ext.UNMASKED_RENDERER_WEBGL:s.gl.RENDERER);
    }
    return {available:!!(s&&!s.failed&&!s.lost&&!s.gl.isContextLost()),
      renderer,backend:'webgl',drawCalls:s?.drawCalls||0};
  }
  // Drops the WebGL context, its buffers and the CPU-side vertex/luma arrays.
  // The next render re-creates them (one shader compile).
  function dispose() {
    const s=state;
    state=undefined;
    if(!s) return;
    try {
      const gl=s.gl;
      if(gl&&!gl.isContextLost()) {
        if(s.buffer) gl.deleteBuffer(s.buffer);
        if(s.cornerBuffer) gl.deleteBuffer(s.cornerBuffer);
        if(s.program) gl.deleteProgram(s.program);
        gl.getExtension('WEBGL_lose_context')?.loseContext();
      }
    } catch(e) { /* Context teardown is best effort. */ }
    s.data=null;s.expanded=null;s.luma=null;s.buffer=null;s.cornerBuffer=null;s.program=null;s.capacity=0;
    if(s.canvas){s.canvas.width=1;s.canvas.height=1;}
  }
  global.ImageMetaScopeGpu=Object.freeze({renderVectorscopeTrace,renderWaveformTrace,getStatus,dispose});
})(typeof window!=='undefined'?window:globalThis);
