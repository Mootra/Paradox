// Concatenate target-engine sensors with frozen Hybrid features and all
// 18 action scores. The last three channels form a continuous action prior.
const sideChannels=[856,857,858,859,862,863,866,867,874,875,880,881,882,883,884,885,886,887,888,889,
                    890,891,893,894,895,896,898,899,1000,1001,1002,1006,1010,1027];
function combine(x,encoding,prediction){
  const {obs,local}=encoding,{logits,hidden}=prediction;
  x.set(local);
  for(let i=0;i<256;i++)x[256+i]=hidden[i]*.35;
  let best=-Infinity;
  for(let i=0;i<18;i++){
    x[512+i]=Math.tanh(logits[i]/12);
    if(local[16]||!(i&1))best=Math.max(best,logits[i]);
  }
  for(let j=0;j<9;j++)x[530+j]=obs[1018+j];
  for(let j=0;j<34;j++)x[539+j]=obs[sideChannels[j]];
  let den=0,move=0,turn=0,fire=0;
  for(let i=0;i<18;i++){
    if(!local[16]&&(i&1))continue;
    const weight=Math.exp((logits[i]-best)*.5);
    den+=weight;move+=weight*(Math.floor(i/6)-1);turn+=weight*(Math.floor(i/2)%3-1);
    if(i&1)fire+=weight;
  }
  x[573]=move/den;x[574]=turn/den;x[575]=local[16]?2*fire/den-1:0;
  return x;
}
