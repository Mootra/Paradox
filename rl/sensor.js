function createSensor(arena,constants) {
  const {cos,sin,sqrt,min,max,abs,PI}=Math;
  const {cols:w,rows:h,cellSize:S}=arena, cells=w*h;
  const R=constants.tankWallRadius,B=constants.bulletWallRadius,V=constants.bulletSpeed,
        H=constants.hitRadius,F=constants.tankSpeed,U=constants.tankReverseSpeed,
        dt=constants.fixedDt,K=constants.turnSpeed,L=constants.barrelLength,CD=constants.fireCooldown;
  const walls=arena.segments,grid=Array.from({length:cells},()=>[]),links=Array.from({length:cells},()=>[]);
  const cx=x=>min(w-1,max(0,Math.floor(x/S))),cy=y=>min(h-1,max(0,Math.floor(y/S))),cell=(x,y)=>cy(y)*w+cx(x);
  const X=i=>(i%w+.5)*S,Y=i=>(Math.floor(i/w)+.5)*S;
  const bfs=new Int32Array(cells),q=new Int32Array(cells),unit=a=>max(-1,min(1,a));
  for(const s of walls){
    const pad=R+2;
    for(let j=cy(s.y1-pad);j<=cy(s.y2+pad);j++)for(let i=cx(s.x1-pad);i<=cx(s.x2+pad);i++)grid[j*w+i].push(s);
  }
  const dirs=Array.from({length:16},(_,k)=>[cos(k*PI/8),sin(k*PI/8)]);
  for(let i=0;i<cells;i++){
    const c=arena.cells[Math.floor(i/w)][i%w];
    if(!c.n&&i>=w)links[i].push(i-w);
    if(!c.e&&i%w<w-1)links[i].push(i+1);
    if(!c.s&&i+w<cells)links[i].push(i+w);
    if(!c.w&&i%w)links[i].push(i-1);
  }
  function next(a,b){
    if(a===b)return a;
    bfs.fill(-1);q[0]=b;bfs[b]=b;
    for(let j=0,n=1;j<n;j++){
      const p=q[j],list=links[p];
      for(let k=0;k<list.length;k++){
        const t=list[k];
        if(bfs[t]>=0)continue;
        bfs[t]=p;
        if(t===a)return p;
        q[n++]=t;
      }
    }
    return a;
  }
  let nx=0,ny=0;
  function cast(x,y,dx,dy,r){
    const xx=x+dx,yy=y+dy,l=min(x,xx),t=min(y,yy),u=max(x,xx),b=max(y,yy);
    const vv=dx*dx+dy*dy,x0=cx(l),x1=cx(u),y0=cy(t),y1=cy(b);
    let best=1+1e-12;
    if(vv<1e-9)return best;
    for(let j=y0;j<=y1;j++)for(let i=x0;i<=x1;i++){
      const list=grid[j*w+i];
      for(let k=0;k<list.length;k++){
        const a=list[k];
        if(a.x1>u+r||a.x2<l-r||a.y1>b+r||a.y2<t-r)continue;
        const hor=a.y1===a.y2,speed=hor?dy:dx;
        if(abs(speed)>1e-9){
          const side=speed>0?-1:1,z=((hor?a.y1:a.x1)+side*r-(hor?y:x))/speed;
          if(z>=0&&z<best){
            const p=hor?x+dx*z:y+dy*z;
            if(hor?p>=a.x1&&p<=a.x2:p>=a.y1&&p<=a.y2){best=z;nx=hor?0:side;ny=hor?side:0;}
          }
        }
        for(let v=0;v<2;v++){
          const px=x-(v?a.x2:a.x1),py=y-(v?a.y2:a.y1),f=px*dx+py*dy;
          if(f>=0)continue;
          const disc=f*f-vv*(px*px+py*py-r*r);
          if(disc<0)continue;
          const z=(-f-sqrt(disc))/vv;
          if(z<0||z>=best)continue;
          const ax=px+dx*z,ay=py+dy*z,len=sqrt(ax*ax+ay*ay);
          if(ax*dx+ay*dy<0&&len>1e-9){best=z;nx=ax/len;ny=ay/len;}
        }
      }
    }
    return best;
  }
  function resolve(x,y){
    for(let k=0;k<3;k++){
      const list=grid[cell(x,y)],ox=x,oy=y;
      let shift=false;
      for(let j=0;j<list.length;j++){
        const a=list[j];
        if(a.x1>ox+R||a.x2<ox-R||a.y1>oy+R||a.y2<oy-R)continue;
        const dx=x-max(a.x1,min(a.x2,x)),dy=y-max(a.y1,min(a.y2,y)),l=sqrt(dx*dx+dy*dy);
        if(l>=R)continue;
        shift=true;
        if(l<1e-9)x+=R*.5;
        else{x+=dx/l*(R-l);y+=dy/l*(R-l);}
      }
      if(!shift)break;
    }
    return [max(R,min(w*S-R,x)),max(R,min(h*S-R,y))];
  }
  function near(o,x,y,vx,vy,horizon,skip,spawn=false){
    let bx=o.x,by=o.y,ux=o.vx,uy=o.vy,bn=o.bounces||0,now=0;
    const limit=min(horizon,o.remainingTime??o.ttl??horizon);
    let gap=1e6,time=2,rx=0,ry=0,ax=0,ay=0,hits=0;
    if(spawn){
      let dt=L/V;
      for(let j=0;j<5&&dt>1e-7;j++){
        const f=cast(bx,by,ux*dt,uy*dt,B),n=min(1,f)*dt;
        bx+=ux*n;by+=uy*n;
        if(f>1)break;
        bx+=nx*.02;by+=ny*.02;
        const a=2*(ux*nx+uy*ny);ux-=nx*a;uy-=ny*a;bn++;dt-=n;
      }
      if(bn&&skip>0)skip=.06;
    }
    for(let j=0;j<9&&now<limit;j++){
      const delta=limit-now,z=cast(bx,by,ux*delta,uy*delta,B),len=min(1,z)*delta;
      if(now+len>=skip){
        const dx=bx-x-vx*now,dy=by-y-vy*now,wx=ux-vx,wy=uy-vy;
        const t=max(0,skip-now,min(len,-(dx*wx+dy*wy)/max(1e-6,wx*wx+wy*wy)));
        const a=dx+wx*t,b=dy+wy*t,r=a*a+b*b;
        if(r<gap){gap=r;time=now+t;rx=a;ry=b;ax=ux;ay=uy;hits=bn;}
      }
      if(z>1)break;
      bx+=ux*len+nx*.02;by+=uy*len+ny*.02;
      const dot=2*(ux*nx+uy*ny);ux-=nx*dot;uy-=ny*dot;bn++;
      now+=len;skip=min(skip,max(now,.06));
    }
    return {gap:sqrt(gap),time,rx,ry,ax,ay,hits};
  }
  function skip(o,m){return o.ownerId===m.id?max(0,(o.bounces?.06:constants.selfHitGrace)-o.age):0;}
  const score=(r,t)=>(1-min(1,r/48))*(1-min(1,t/1.6));
  const f=new Float32Array(256),danger=[],order=[],nearby=[];
  function observe(world,m,last,style){
    f.fill(0);danger.length=0;order.length=0;nearby.length=0;
    const u=cos(m.angle),v=sin(m.angle),x=m.x,y=m.y,allies=world.allies||[],enemies=world.enemies;
    for(let side=0;side<=1;side++){
      const group=side?allies:enemies;
      for(let j=0;j<group.length;j++){
        const a=group[j],dx=a.x-x,dy=a.y-y;
        order.push({a,side,d:sqrt(dx*dx+dy*dy)+side*85});
      }
    }
    order.sort((a,b)=>a.d-b.d);
    let id=0;while(order[id].side)id++;
    const e=order[id].a,range=max(1e-12,order[id].d);
    if(id>=4)order[3]=order[id];
    const dx=e.x-x,dy=e.y-y,ax=dx/range,ay=dy/range,ex=cos(e.angle),ey=sin(e.angle);
    for(let j=0;j<16;j++){
      const a=dirs[j];
      f[j]=sqrt(min(1,cast(x,y,(u*a[0]-v*a[1])*180,(u*a[1]+v*a[0])*180,R)));
    }
    f[16]=+(m.cooldown<=dt&&m.activeBullets<constants.maxBullets);
    f[17]=min(1,m.cooldown/CD);f[18]=m.activeBullets/constants.maxBullets;
    f[19]=(u*m.vx+v*m.vy)/F;f[20]=(u*m.vy-v*m.vx)/F;
    f[21]=last.move;f[22]=last.turn;f[23]=+last.shoot;f[24]=+!!world.friendlyFire;f[25]=+(world.mode==='team');
    f[26]=min(1,enemies.length/5);f[27]=min(1,allies.length/3);f[28+style]=1;
    const seen=cast(x,y,dx,dy,B)>1;
    let gx=ax,gy=ay;
    if(!seen||cast(x,y,dx,dy,R-.05)<=1){
      const a=cell(x,y),b=cell(e.x,e.y);let j=next(a,b);
      if(j!==a&&j!==b&&bfs[j]>=0&&cast(x,y,X(bfs[j])-x,Y(bfs[j])-y,R-.05)>1)j=bfs[j];
      if(cast(x,y,X(j)-x,Y(j)-y,R-.05)<=1)j=a;
      gx=X(j)-x;gy=Y(j)-y;const len=max(1e-12,sqrt(gx*gx+gy*gy));gx/=len;gy/=len;
    }
    f[31]=u*gx+v*gy;f[32]=u*gy-v*gx;f[33]=links[cell(x,y)].length*.25;
    f[34]=u*ax+v*ay;f[35]=u*ay-v*ax;f[36]=+seen;f[37]=min(1,range/320);
    f[38]=unit((u*dy-v*dx)/24);f[39]=-ex*ax-ey*ay;
    for(let j=0;j<5;j++){
      const a=m.angle+(j===0?0:j===1?-K*2*dt:j===2?K*2*dt:j===3?-PI/12:PI/12);
      const o={x,y,vx:cos(a)*V,vy:sin(a)*V},r=near(o,e.x,e.y,e.vx*.6,e.vy*.6,.92,0);
      f[40+j]=score(r.gap,r.time);
      if(!j){
        f[45]=min(1,r.hits/2);f[46]=score(near(o,e.x,e.y,0,0,.92,0).gap,r.time);
        const t=near(o,x,y,m.vx*.55,m.vy*.55,.52,.12);f[47]=score(t.gap,t.time);
      }
    }
    for(let k=0;k<min(4,order.length);k++){
      const {a,side}=order[k],i=64+20*k;
      const dx=a.x-x,dy=a.y-y,l=max(1e-12,sqrt(dx*dx+dy*dy)),rx=dx/l,ry=dy/l,tx=cos(a.angle),ty=sin(a.angle);
      f[i]=1;f[i+1]=side;f[i+2]=unit((u*dx+v*dy)/250);f[i+3]=unit((u*dy-v*dx)/250);
      f[i+4]=u*rx+v*ry;f[i+5]=u*ry-v*rx;f[i+6]=u*tx+v*ty;f[i+7]=u*ty-v*tx;
      let cooldown=a.cooldown,count=a.activeBullets;
      if(cooldown==null||count==null){
        let remaining=0,visible=0;
        for(const b of world.bullets)if(b.ownerId===a.id){remaining=max(remaining,CD-b.age);visible++;}
        cooldown??=remaining;count??=visible;
      }
      f[i+8]=(u*a.vx+v*a.vy)/F;f[i+9]=(u*a.vy-v*a.vx)/F;f[i+10]=min(1,cooldown/CD);f[i+11]=count/constants.maxBullets;
      f[i+12]=+(cooldown<=dt&&count<constants.maxBullets);f[i+13]=+(cast(x,y,dx,dy,B)>1);
      f[i+14]=-tx*rx-ty*ry;f[i+15]=unit((tx*dy-ty*dx)/24);f[i+16]=unit((u*dy-v*dx)/24);
      f[i+17]=min(1,l/120);f[i+18]=(rx*a.vy-ry*a.vx)/F;f[i+19]=links[cell(a.x,a.y)].length*.25;
    }
    for(let k=0;k<world.bullets.length;k++){
      const o=world.bullets[k],own=o.ownerId===m.id;
      if(!own&&world.mode==='team'&&!world.friendlyFire&&m.team===o.team)continue;
      const dx=o.x-x,dy=o.y-y,d=dx*dx+dy*dy;
      if(d>535*535)continue;
      const r=near(o,x,y,0,0,1.5,skip(o,m));
      danger.push({r,key:r.gap+r.time*55,o,dx,dy,d,own});
    }
    danger.sort((a,b)=>a.key-b.key);
    for(let k=0;k<min(8,danger.length);k++){
      const {r,o,dx,dy,d,own}=danger[k],i=144+k*14;
      if(d<115*115)nearby.push(o);
      f[i]=1;f[i+1]=+own;f[i+2]=unit((u*dx+v*dy)/160);f[i+3]=unit((u*dy-v*dx)/160);
      f[i+4]=(u*o.vx+v*o.vy)/V;f[i+5]=(u*o.vy-v*o.vx)/V;
      f[i+6]=min(1,r.time/1.5);f[i+7]=min(1,r.gap/60);
      f[i+8]=unit((u*r.rx+v*r.ry)/42);f[i+9]=unit((u*r.ry-v*r.rx)/42);
      f[i+10]=(u*r.ax+v*r.ay)/V;f[i+11]=(u*r.ay-v*r.ax)/V;
      f[i+12]=min(1,(o.remainingTime??o.ttl)/1.5);f[i+13]=min(1,(r.hits-o.bounces)*.5);
      if(!k)for(let j=0;j<8;j++)f[48+j]=f[i+4+j];
    }
    for(let k=0;k<5;k++){
      const speed=(k-2)*.5*(k<2?U:F);
      let gap=65;
      for(let j=0;j<nearby.length;j++){const o=nearby[j];gap=min(gap,near(o,x,y,u*speed,v*speed,.32,skip(o,m)).gap);}
      f[56+k]=unit((gap-H)/32);
    }
    f[61]=unit((range-65)/50);f[62]=unit((ex*dy-ey*dx)/24);f[63]=unit((ax*e.vy-ay*e.vx)/F);
    return f;
  }
  function project(world,m,move,turn,shoot){
    const x=m.x,y=m.y;
    shoot=shoot&&!!f[16];
    if(nearby.length){
      const a=m.angle+turn*.3,ux=cos(a),uy=sin(a);
      const safe=mv=>{
        const speed=mv*(mv<0?U:F),p=resolve(x+ux*speed*.2,y+uy*speed*.2);
        let gap=1000;
        for(let j=0;j<nearby.length;j++){
          const o=nearby[j];gap=min(gap,near(o,x,y,(p[0]-x)*5,(p[1]-y)*5,.2,skip(o,m)).gap);
        }
        return gap;
      };
      if(safe(move)<H){
        let best=move,cost=10;
        for(let j=-1;j<=1;j+=.5)if(abs(move-j)<cost&&safe(j)>=H+1.5){best=j;cost=abs(move-j);}
        move=best;
      }
    }
    if(shoot){
      const a=m.angle+turn*K*dt,ux=cos(a),uy=sin(a),speed=move*(move<0?U:F),vx=ux*speed,vy=uy*speed;
      const p=resolve(x+vx*dt,y+vy*dt),o={x:p[0],y:p[1],vx:ux*V,vy:uy*V};
      if(near(o,p[0],p[1],vx,vy,.45,constants.selfHitGrace,true).gap<H-1)shoot=false;
      if(world.mode==='team'&&world.friendlyFire)for(const b of world.allies)
        if(near(o,b.x,b.y,b.vx,b.vy,.6,0,true).gap<H)shoot=false;
    }
    return {move,turn,shoot};
  }
  return {observe,project};
}
