// Separate scratch space from per-match recurrent state.
function initActor(weights){
  const {max,exp,sqrt,tanh}=Math;
  const alloc=n=>new Float32Array(n);
  const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const lookup=new Uint8Array(128);
  for(let i=0;i<64;i++)lookup[alphabet.charCodeAt(i)]=i;
  function load(layer){
    const [w,h,encoded,scale,bias]=layer;
    const a=new Int8Array(w*h);
    for(let k=0,p=0;k<encoded.length;k+=4){
      const v=(lookup[encoded.charCodeAt(k)]<<18)|(lookup[encoded.charCodeAt(k+1)]<<12)|
              (lookup[encoded.charCodeAt(k+2)]<<6)|lookup[encoded.charCodeAt(k+3)];
      a[p++]=v>>16;a[p++]=v>>8;a[p++]=v;
    }
    return {w,h,a,scale:new Float32Array(scale),bias:new Float32Array(bias)};
  }
  const W={};
  for(const k of ['e1','e2','b1','b2','enc','res','wx','wh','mix','head'])W[k]=load(weights[k]);
  function linear(layer,x,out,offset=0){
    const {w,h,a,scale,bias}=layer;
    for(let i=0,p=0;i<h;i++){
      let sum=0,j=offset,end=offset+w;
      for(;j+7<end;j+=8,p+=8)sum+=a[p]*x[j]+a[p+1]*x[j+1]+a[p+2]*x[j+2]+a[p+3]*x[j+3]+
                            a[p+4]*x[j+4]+a[p+5]*x[j+5]+a[p+6]*x[j+6]+a[p+7]*x[j+7];
      for(;j<end;j++,p++)sum+=a[p]*x[j];
      out[i]=bias[i]+scale[i]*sum;
    }
  }
  const sigmoid=x=>1/(1+exp(-x)),silu=x=>x*sigmoid(x);
  const x=alloc(192),y=alloc(384),r=alloc(256),wx=alloc(384),wh=alloc(384),mix=alloc(128),out=alloc(5);
  const t=alloc(32),v=alloc(32),[gamma,beta]=weights.norm;
  function pool(f,offset,width,length,first,second,base){
    x.fill(0,base,base+64);
    let count=0;
    for(let j=0;j<length;j++){
      const k=offset+j*width;
      if(!f[k])continue;
      linear(first,f,t,k);
      for(let i=0;i<32;i++)t[i]=silu(t[i]);
      linear(second,t,v);
      for(let i=0;i<32;i++){
        const val=silu(v[i]);
        x[base+i]=count?max(x[base+i],val):val;
        x[base+32+i]+=val;
      }
      count++;
    }
    for(let i=0;i<32;i++){
      if(count<length)x[base+i]=max(0,x[base+i]);
      x[base+32+i]/=max(1,count);
    }
  }
  function evaluate(f,h){
    for(let j=0;j<64;j++)x[j]=f[j];
    pool(f,64,20,4,W.e1,W.e2,64);
    pool(f,144,14,8,W.b1,W.b2,128);
    linear(W.enc,x,y);
    let sum=0,sq=0;
    for(let j=0;j<256;j++){sum+=y[j];sq+=y[j]*y[j];}
    const mean=sum/256,scale=1/sqrt(sq/256-mean*mean+1e-5);
    for(let j=0;j<256;j++)y[j]=silu((y[j]-mean)*scale*gamma[j]+beta[j]);
    linear(W.res,y,r);
    for(let j=0;j<256;j++)y[j]+=silu(r[j]);
    linear(W.wx,y,wx);
    linear(W.wh,h,wh);
    for(let j=0;j<128;j++){
      const reset=sigmoid(wx[j]+wh[j]),z=sigmoid(wx[j+128]+wh[j+128]);
      const candidate=tanh(wx[j+256]+reset*wh[j+256]);
      y[256+j]=h[j]=Math.fround(candidate+(h[j]-candidate)*z);
    }
    linear(W.mix,y,mix);
    for(let j=0;j<128;j++)mix[j]=silu(mix[j]);
    linear(W.head,mix,out);
    out[0]=2.4*tanh(out[0]/2.4);out[1]=2.4*tanh(out[1]/2.4);
    out[2]=max(-8,Math.min(8,out[2]));
    out[3]=-.75+.86*tanh(out[3]);out[4]=-.75+.86*tanh(out[4]);
    return out;
  }
  // Validate the packed layers for each style when loading, never carry
  // these hidden states into play. Loading time is measured separately.
  const probe=alloc(256);
  probe[64]=probe[144]=1;
  for(let i=0;i<3;i++){
    probe[28+i]=1;
    const test=evaluate(probe,Array(128).fill(0));
    if(!Number.isFinite(test[0]+test[1]+test[2]))throw Error('Invalid Paradox weights');
    probe[28+i]=0;
  }
  return evaluate;
}
