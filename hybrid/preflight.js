// Run a bounded end-to-end check once at script initialization. Its synthetic
// state is private and none of its history carries into a game.
(function selfCheck(){
  const cells=Array.from({length:3},(_,y)=>Array.from({length:3},(_,x)=>({n:!y,e:x===2,s:y===2,w:!x})));
  const segments=[{x1:0,y1:0,x2:240,y2:0},{x1:0,y1:240,x2:240,y2:240},
                  {x1:0,y1:0,x2:0,y2:240},{x1:240,y1:0,x2:240,y2:240}];
  const arena={cells,segments,rows:3,cols:3,cellSize:80};
  const constants={tankRadius:14,wallHalfThickness:3,bulletRadius:3.5,tankSpeed:155,tankReverseSpeed:105,
                   turnSpeed:3.4,bulletSpeed:295,barrelLength:19,fireCooldown:.24,maxBullets:5,bulletTtl:7.5};
  const me={id:'a',x:80,y:120,vx:0,vy:0,angle:0,alive:true,cooldown:0,activeBullets:0};
  const enemies=[{...me,id:'b',x:168,angle:2.9}];
  const bullets=[{x:83,y:173,vx:0,vy:-295,ownerId:'b',age:.4,bounces:0,remainingTime:2}];
  const state={arena,constants,enemies,bullets,allies:[],mode:'ffa',dt:1/30,time:0,tick:0};
  const temp={};
  for(let j=0;j<4;j++){
    state.tick=j;me.angle=.07*j;
    const cmd=update(state,me,temp);
    if(!(Math.abs(cmd.move)<=1&&Math.abs(cmd.turn)<=1&&typeof cmd.shoot==='boolean'))throw Error('Invalid controller');
  }
  sensors.delete(arena);
})();
