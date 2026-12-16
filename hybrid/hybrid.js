// Frozen Cichlider Hybrid actor. Keep tensor order and Float32 results.
// No network, asynchronous setup or host-specific decoding APIs in play.
function unpackBytes(s,n){
  const alpha='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const lookup=new Uint8Array(128),bytes=new Uint8Array(n);
  for(let i=0;i<64;i++)lookup[alpha.charCodeAt(i)]=i;
  for(let i=0,p=0;i<s.length;i+=4){
    const v=(lookup[s.charCodeAt(i)]<<18)|(lookup[s.charCodeAt(i+1)]<<12)|
            (lookup[s.charCodeAt(i+2)]<<6)|lookup[s.charCodeAt(i+3)];
    bytes[p++]=v>>16;bytes[p++]=v>>8;bytes[p++]=v;
  }
  return bytes;
}
function mat(a,x,y,bias,scale){
  let p=0;
  const n=x.length;
  for(let k=0;k<y.length;k++){
    let s=0,j=0;
    for(;j+7<n;j+=8,p+=8){
      s+=a[p]*x[j]+a[p+1]*x[j+1]+a[p+2]*x[j+2]+a[p+3]*x[j+3]+
         a[p+4]*x[j+4]+a[p+5]*x[j+5]+a[p+6]*x[j+6]+a[p+7]*x[j+7];
    }
    for(;j<n;j++,p++)s+=a[p]*x[j];
    y[k]=bias[k]+(scale?s*scale[k]:s);
  }
}
function loadHybrid(manifest,encoded){
  const {tanh,max,min}=Math,vec=n=>new Float32Array(n);
  const weights=new Float32Array(unpackBytes(encoded,manifest.floats*4).buffer);
  function get(k){
    const {offset,length}=manifest.tensors[k];
    return weights.subarray(offset,offset+length);
  }
  function layer(name,kind){
    const w=get(name+'.weight'),b=get(name+'.bias'),out=vec(b.length);
    return x=>{
      mat(w,x,out,b,null);
      if(kind)for(let j=0;j<out.length;j++)out[j]=kind===1?max(0,out[j]):tanh(out[j]);
      return out;
    };
  }
  const map=layer('map.5',2),b1=layer('bullets.0',1),b2=layer('bullets.2',1);
  const scalars=layer('scalars.0',2),trunk=layer('trunk.0',2),actor=layer('actor',0);
  const d1=layer('dodge_delta.0',2),d2=layer('dodge_delta.2',0);
  const f1=layer('ammo_delta.0',2),f2=layer('ammo_delta.2',0);
  const prior=get('ammo_alpha_old'),strength=get('dodge_alpha_old')[0],idle=get('idle_logit_penalty')[0];
  const base=vec(7*168),conv1=vec(16*168),conv2=vec(32*30),cache=new WeakMap();
  // Zero padding. X is the outer spatial axis in the upstream actor.
  function kernel(name,n,outC,stride){
    const w=get(name+'.weight'),b=get(name+'.bias');
    return (src,dst)=>{
      let index=0;
      for(let o=0;o<outC;o++)for(let j=0;j<12;j+=stride)for(let i=0;i<10;i+=stride){
        let s=b[o],p=o*n*9,k=j*12+i;
        for(let c=0;c<n;c++,p+=9,k+=168){
          s+=src[k]*w[p]+src[k+1]*w[p+1]+src[k+2]*w[p+2]+
             src[k+12]*w[p+3]+src[k+13]*w[p+4]+src[k+14]*w[p+5]+
             src[k+24]*w[p+6]+src[k+25]*w[p+7]+src[k+26]*w[p+8];
        }
        if(stride===1)dst[o*168+j*12+i+13]=max(0,s);
        else dst[index++]=max(0,s);
      }
    };
  }
  const one=kernel('map.0',7,16,1),two=kernel('map.2',16,32,2);
  function grid(obs,key){
    let entry=cache.get(obs);
    if(entry&&entry.key===key&&key>=0)return entry.value;
    let p=0;
    for(let j=0;j<12;j++)for(let i=0;i<10;i++)for(let c=0;c<7;c++)
      base[168*c+j*12+i+13]=obs[p++];
    one(base,conv1);two(conv1,conv2);
    const value=map(conv2);
    if(!entry){entry={value:vec(128)};cache.set(obs,entry);}
    entry.key=key;entry.value.set(value);
    return value;
  }
  const joint=vec(320),sc=vec(88),row=vec(10);
  function evaluate(obs,mask,dodge,key=-1){
    joint.set(grid(obs,key));
    for(let i=0;i<60;i++)sc[i]=obs[i+840];
    for(let i=0;i<28;i++)sc[i+60]=obs[i+1000];
    joint.set(scalars(sc),128);
    joint.fill(0,256);
    let n=0;
    for(let j=0;j<10;j++)if(mask[j]){
      for(let i=0;i<10;i++)row[i]=obs[900+10*j+i];
      const v=b2(b1(row));
      for(let k=0;k<32;k++){joint[256+k]+=v[k];joint[288+k]=max(joint[288+k],v[k]);}
      n++;
    }
    if(n)for(let i=256;i<288;i++)joint[i]/=n;
    const hidden=trunk(joint),logits=actor(hidden);
    const gain=strength+d2(d1(hidden))[0],adj=f2(f1(hidden));
    const ammo=obs[863],soon=obs[890]*(1-max(0,min(1,obs[893]*3)));
    const fire=(prior[0]+adj[0])*ammo+(prior[1]+adj[1])*soon-
      (prior[2]+adj[2])*(1-ammo)**2*(1-soon)-(prior[3]+adj[3])*obs[891];
    for(let i=0;i<18;i++){
      logits[i]+=gain*dodge[i>>1];
      if(i%2)logits[i]+=fire;
    }
    const pressure=max(0,min(1,(obs[1027]*25-8)/17))*idle;
    logits[8]-=pressure;logits[9]-=pressure;
    return {logits,hidden};
  }
  // Pay the first convolution dispatch at load. All state used during a
  // decision is read from the supplied observation or the match memory.
  const test=evaluate(vec(1028),vec(10),vec(9));
  if(!Number.isFinite(test.logits[0]))throw Error('Invalid Hybrid weights');
  return evaluate;
}
function actionIndex(logits,ready){
  let best=0;
  for(let j=1;j<18;j++)if((ready||!(j%2))&&logits[j]>logits[best])best=j;
  return best;
}
function fromIndex(a){
  return {move:Math.floor(a/6)-1,turn:Math.floor(a/2)%3-1,shoot:!!(a%2)};
}
function port(encoding){
  const {obs,mask,key}=encoding;
  return hybridPolicy(obs,mask,obs.subarray(1018,1027),key);
}
