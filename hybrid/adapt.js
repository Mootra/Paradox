function makeAdapter(params,options){
  const {tanh,exp,max,min}=Math;
  function linear(pack){
    const [n,m,text,scales,biases]=pack;
    // Expand signed bytes once so both networks share the same typed-array
    // fast path. Apply the learned row scale after the unrounded sum.
    const a=new Float32Array(new Int8Array(unpackBytes(text,n*m).buffer));
    const y=new Float32Array(m),w=new Float32Array(scales),b=new Float32Array(biases);
    return x=>{mat(a,x,y,b,w);return y;};
  }
  const first=linear(params.first),mid=linear(params.mid),end=linear(params.end),out=linear(params.out);
  const x=new Float32Array(576),gain=params.gain;
  function activate(a){
    for(let j=0;j<a.length;j++)a[j]/=1+exp(-a[j]);
    return a;
  }
  function forward(input){
    const skip=activate(first(input)),z=activate(end(activate(mid(skip))));
    for(let i=0;i<z.length;i++)z[i]+=skip[i];
    const p=out(z);
    for(let i=0;i<3;i++)p[i]+=gain[i]*input[573+i];
    return p;
  }
  const test=forward(x);
  if(!Number.isFinite(test[0]+test[1]+test[2]))throw Error('Invalid adapter weights');
  function choose(encoding,prediction){
    combine(x,encoding,prediction);
    const p=forward(x);
    const fire=options.fire??0;
    return {move:tanh(p[0]),turn:tanh(p[1]),shoot:p[2]>fire};
  }
  choose.forward=forward;
  return choose;
}
