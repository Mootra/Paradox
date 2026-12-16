  // Schema 24, x-major grid. Local physics and the full navigation graph use
  // the real size, even when the 12 by 10 camera needs to follow the player.
  const obs=new Float32Array(1028),mask=new Uint8Array(10);
  const dist=new Int32Array(cells),depth=new Float32Array(cells);
  const sight=constants.wallHalfThickness,span=(w+h)*S;
  for(let start=0;start<cells;start++){
    if(links[start].length!==1)continue;
    let node=start,prior=-1;
    const lane=[];
    while(node!==undefined && links[node].length<=2 && lane.length<cells){
      lane.push(node);
      const next=links[node].find(v=>v!==prior);
      prior=node;node=next;
    }
    for(let k=0;k<lane.length;k++)depth[lane[k]]=max(depth[lane[k]],min(1,(lane.length-k)/5));
  }
  let lastCell=-1,lastMap=-1;
  function mapCells(a,b){
    const key=a*cells+b;
    if(lastMap===key)return key;
    lastMap=key;
    const off=(p,t,n,limit)=>max(0,min(n-limit,max(p-limit+1,min(p,Math.round((p+t-limit+1)*.5)))));
    const sx=off(a%w,b%w,w,12),sy=off(Math.floor(a/w),Math.floor(b/w),h,10);
    obs.fill(0,0,840);
    for(let i=sx;i<min(w,sx+12);i++)for(let j=sy;j<min(h,sy+10);j++){
      const k=7*((i-sx)*10+j-sy),z=arena.cells[j][i];
      obs[k]=1;obs[k+1]=+z.n;obs[k+2]=+z.e;obs[k+3]=+z.s;obs[k+4]=+z.w;
      obs[k+5]=+(j*w+i===a);obs[k+6]=+(j*w+i===b);
    }
    return key;
  }
  function navigation(a,b,u,v){
    if(lastCell!==b){
      lastCell=b;dist.fill(-1);dist[b]=0;q[0]=b;
      for(let j=0,n=1;j<n;j++){
        const t=q[j];
        for(const z of links[t])if(dist[z]===-1){dist[z]=dist[t]+1;q[n++]=z;}
      }
    }
    obs[880]=dist[a]<0?1:min(1,dist[a]/60);
    for(const z of links[a])if(dist[z]>=0&&dist[z]<dist[a]){
      const x=X(z)-X(a),y=Y(z)-Y(a),ax=u*x+v*y,ay=u*y-v*x;
      obs[881+(abs(ax)>=abs(ay)?(ax>0?0:2):(ay>0?1:3))]=1;break;
    }
    obs[888]=depth[a];obs[889]=depth[b];
  }
  function aim(k,a,t){
    const shot={x:a.x,y:a.y,vx:V*cos(a.angle),vy:V*sin(a.angle)};
    const period=22.5*S/V;
    const goal=near(shot,t.x,t.y,0,0,period/3,0,true);
    const own=near(shot,a.x,a.y,0,0,period/3,constants.selfHitGrace,true);
    const bad=own.gap<H&&(goal.gap>=H||own.time<=goal.time),ok=!bad&&goal.gap<H;
    obs[k+(ok?0:bad?1:2)]=1;
    obs[k+3]=ok?goal.time/period:bad?own.time/period:1/3;
    obs[k+4]=goal.gap>=2*S?1:min(1,goal.gap/span);
  }
  // Shared game-object paths for nine no-fire moves. Keep 18 target decision
  // frames and include the two physics substeps of each curved motion.
  const steps=18,track=new Float64Array(10*steps*2),counts=new Int32Array(steps);
  const tickSeconds=2*dt;
  function safety(m){
    counts.fill(0);
    let total=0,far=8*S;
    for(let i=0;i<min(10,danger.length);i++){
      const {o,d,own}=danger[i];
      const range=sqrt(d);
      if(range>(F+V)*tickSeconds*steps+H+10){far=min(far,range);continue;}
      let x=o.x,y=o.y,vx=o.vx,vy=o.vy,bounces=o.bounces;
      for(let j=0;j<steps;j++){
        const t=(j+1)*tickSeconds;
        if((o.remainingTime??o.ttl)<t)break;
        let left=tickSeconds;
        for(let k=0;k<5&&left>1e-7;k++){
          const z=cast(x,y,vx*left,vy*left,B),len=min(1,z)*left;
          x+=vx*len;y+=vy*len;
          if(z>1)break;
          x+=nx*.02;y+=ny*.02;
          const dot=2*(vx*nx+vy*ny);vx-=dot*nx;vy-=dot*ny;left-=len;bounces++;
        }
        if(own&&o.age+t<(bounces?.06:constants.selfHitGrace))continue;
        const i2=2*(j*10+counts[j]++);track[i2]=x;track[i2+1]=y;total++;
      }
    }
    for(let a=0;a<9;a++){
      let gap=far*far,lost=-1;
      if(total){
        const move=Math.floor(a/3)-1,turn=a%3-1;
        const stride=move*(move<0?U:F)*dt,inc=turn*K*dt;
        let x=m.x,y=m.y,rad=m.angle;
        for(let j=0;j<steps;j++){
          if(move)for(let r=0;r<2;r++){
            rad+=inc;
            const p=resolve(x+cos(rad)*stride,y+sin(rad)*stride);x=p[0];y=p[1];
          }
          for(let k=j*20,end=k+counts[j]*2;k<end;k+=2){
            const dx=track[k]-x,dy=track[k+1]-y;
            gap=min(gap,dx*dx+dy*dy);
          }
          if(gap<H*H){lost=j;break;}
        }
      }
      obs[1018+a]=lost<0?sqrt(gap)/(8*S):-1+.5*lost/steps;
    }
  }
  function hybrid(world,m,mem){
    const local=observe(world,m,mem.last,mem.style);
    let idx=0;
    while(order[idx].side)idx++;
    const e=order[idx].a;
    const dx=e.x-m.x,dy=e.y-m.y,range=max(1e-6,sqrt(dx*dx+dy*dy));
    const a=cell(m.x,m.y),b=cell(e.x,e.y),u=cos(m.angle),v=sin(m.angle);
    const key=mapCells(a,b);
    obs.fill(0,840);mask.fill(0);
    navigation(a,b,u,v);
    for(let j=0;j<16;j++){
      const p=dirs[j];
      obs[840+j]=min(1,Math.ceil(32*cast(m.x,m.y,(u*p[0]-v*p[1])*4*S,(u*p[1]+v*p[0])*4*S,sight))/32);
    }
    obs[856]=m.x/(w*S);obs[857]=m.y/(h*S);obs[858]=u;obs[859]=v;
    obs[868]=(u*dx+v*dy)/span;obs[869]=(u*dy-v*dx)/span;
    obs[870]=cos(e.angle-m.angle);obs[871]=sin(e.angle-m.angle);
    for(let s=0;s<2;s++){
      const tank=s?e:m,i=s?872:860,prev=s?(mem.target===tank.id?mem.otherAngle:undefined):mem.angle;
      const da=prev==null?0:tank.angle-prev;
      obs[i]=.16*(u*tank.vx+v*tank.vy)/F;obs[i+1]=.16*(u*tank.vy-v*tank.vx)/F;
      obs[i+2]=unit(Math.atan2(sin(da),cos(da))/(K*tickSeconds));
      const offset=64+min(idx,3)*20;
      obs[i+3]=max(0,1-(s?local[offset+11]:local[18]));
      obs[i+4]=s?local[offset+12]:local[16];obs[i+5]=1;
      const expected=s?0:abs(mem.last.move)*(mem.last.move<0?U:F);
      const speed=sqrt(tank.vx*tank.vx+tank.vy*tank.vy);
      obs[i+6]=+(speed+2<expected);obs[i+7]=+(obs[i+6]&&speed>2);
    }
    mem.target=e.id;mem.otherAngle=e.angle;mem.angle=m.angle;
    obs[885]=range/span;obs[886]=(u*dx+v*dy)/range;obs[887]=(u*dy-v*dx)/range;
    aim(890,m,e);aim(895,e,m);
    obs[1002]=1;
    // In schema 24, slots use one seventh of a source frame whereas
    // incoming_risk uses full frames. Preserve both ranges in cell units.
    const horizon=75*.09*S/(7*V),riskTime=30*.09*S/V;
    for(let j=0;j<min(10,danger.length);j++){
      const {r,o,dx,dy,own}=danger[j],i=900+j*10;
      const z=near(o,e.x,e.y,0,0,riskTime,skip(o,e));
      mask[j]=1;
      obs[i]=(u*dx+v*dy)/span;obs[i+1]=(u*dy-v*dx)/span;
      obs[i+2]=.18*(u*o.vx+v*o.vy)/(7*V);obs[i+3]=.18*(u*o.vy-v*o.vx)/(7*V);
      obs[i+4]=+own;obs[i+5]=+(o.bounces>0);obs[i+6]=min(1,(o.remainingTime??o.ttl)/constants.bulletTtl);
      const harmless=own&&!o.bounces;
      const sr=harmless||dx*dx+dy*dy>(2*S+horizon*V)**2?null:
               r.time<=horizon?r:near(o,m.x,m.y,0,0,horizon,skip(o,m));
      obs[i+7]=+(!!sr&&sr.gap<=H);
      obs[i+8]=+((o.ownerId!==e.id||o.bounces>0)&&z.gap<=H&&z.time<=horizon);
      obs[i+9]=obs[i+7]?sr.time/horizon:1;
      if(r.gap<=H)obs[1000]=max(obs[1000],1-r.time/riskTime);
      if(z.gap<=H)obs[1001]=max(obs[1001],1-z.time/riskTime);
      if(sr)obs[1002]=min(obs[1002],sr.gap/(2*S));
      if(obs[i+7])obs[1010]+=.1;
    }
    obs[1003]=1;obs[1006]=min(1,world.time/30);
    for(let j=0;j<mem.history.length;j++){
      const n=mem.history[j],i=j===0?1007:1008+3*j;
      obs[i]=Math.floor(n/6)*.5;obs[i+1]=(Math.floor(n/2)%3)*.5;obs[i+2]=n%2;
    }
    obs[1017]=mem.changes/max(1,mem.frames-1);obs[1027]=min(1,mem.idle/25);
    safety(m);
    return {obs,mask,local,key,foe:e};
  }
  return {hybrid,project};
