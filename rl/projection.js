// Project the requested control along its curved path at the physics rate.
  // Evaluate alternatives only when a collision is actually predicted.
  const slices=Math.round(.2/dt),pathBars=new Float64Array(8*slices*6*5);
  function savePaths(m){
    let size=0;
    for(let i=0;i<nearby.length;i++){
      const o=nearby[i],own=o.ownerId===m.id;
      let bx=o.x,by=o.y,vx=o.vx,vy=o.vy,bn=o.bounces,age=o.age,ttl=o.remainingTime??o.ttl;
      for(let j=0;j<slices;j++){
        ttl-=dt;age+=dt;
        if(ttl<=0)break;
        let remaining=dt,prior=size;
        for(let k=0;k<5&&remaining>1e-7;k++){
          const hit=cast(bx,by,vx*remaining,vy*remaining,B),d=min(1,hit)*remaining;
          pathBars[size++]=j;pathBars[size++]=bx;pathBars[size++]=by;
          bx+=vx*d;by+=vy*d;
          if(hit<=1){
            bx+=nx*.02;by+=ny*.02;
            const proj=2*(vx*nx+vy*ny);vx-=proj*nx;vy-=proj*ny;bn++;
          }
          pathBars[size++]=bx;pathBars[size++]=by;
          if(hit>1)break;
          remaining-=d;
        }
        if(own&&(age<.06||(!bn&&age<constants.selfHitGrace)))size=prior;
      }
    }
    return size;
  }
  const trail=new Float64Array(slices*2);
  function clear(m,move,turn,size,margin){
    let x=m.x,y=m.y,a=m.angle;
    const speed=move*(move<0?U:F),step=turn*K*dt,rad=(H+margin)*(H+margin);
    for(let j=0;j<slices;j++){
      a+=step;
      const z=resolve(x+cos(a)*speed*dt,y+sin(a)*speed*dt);
      trail[2*j]=x=z[0];trail[2*j+1]=y=z[1];
    }
    for(let k=0;k<size;k+=5){
      const ix=pathBars[k]*2;
      const rx=trail[ix]-pathBars[k+1],ry=trail[ix+1]-pathBars[k+2],dx=pathBars[k+3]-pathBars[k+1],dy=pathBars[k+4]-pathBars[k+2];
      const f=max(0,min(1,(rx*dx+ry*dy)/max(1e-9,dx*dx+dy*dy)));
      if((rx-dx*f)**2+(ry-dy*f)**2<=rad)return false;
    }
    return true;
  }
  function adjust(m,move,turn){
    if(!nearby.length)return [move,turn];
    const size=savePaths(m);
    if(!size||clear(m,move,turn,size,0))return [move,turn];
    let bm=move,bt=turn,cost=Infinity;
    for(let margin of [1.5,0]){
      for(let t of [turn,0,-.5,.5,-1,1])for(let u of [move,-1,-.75,-.5,-.25,0,.25,.5,.75,1]){
        const d=(move-u)**2+(turn-t)**2;
        if(d>=cost||!d)continue;
        if(clear(m,u,t,size,margin)){bm=u;bt=t;cost=d;}
      }
      if(cost<Infinity)break;
    }
    return [bm,bt];
  }
