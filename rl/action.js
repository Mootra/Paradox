function update(world,me,memory){
  if(memory===undefined&&world.me){memory=me;me=world.me;}
  if(me.alive===false||!world.enemies.length)return {move:0,turn:0,shoot:false};
  if(!memory.h||memory.tick>=world.tick){
    memory.h=Array(128).fill(0);
    memory.last={move:0,turn:0,shoot:false};
    memory.style=STYLE;
  }
  memory.tick=world.tick;
  let cache=paradoxSensors.get(world.arena);
  if(!cache){
    const c=world.constants;
    cache=createSensor(world.arena,{
      fixedDt:(world.dt||1/30)/(c.physicsSubsteps||2),
      tankWallRadius:c.tankRadius+c.wallHalfThickness,
      bulletWallRadius:c.bulletRadius+c.wallHalfThickness,hitRadius:c.tankRadius+c.bulletRadius-1.5,selfHitGrace:.16,...c
    });
    paradoxSensors.set(world.arena,cache);
  }
  const f=cache.observe(world,me,memory.last,memory.style);
  const p=paradoxActor(f,memory.h);
  const noise=()=>Math.random()+Math.random()+Math.random()+Math.random()+Math.random()+Math.random()-3;
  const temp=TEMPERATURE;
  const move=Math.tanh(p[0]+(temp?temp*1.41421356*noise()*Math.exp(p[3]):0));
  const turn=Math.tanh(p[1]+(temp?temp*1.41421356*noise()*Math.exp(p[4]):0));
  const shoot=temp?Math.random()<1/(1+Math.exp(-p[2]/temp)):p[2]>0;
  return memory.last=cache.project(world,me,move,turn,shoot);
}
const paradoxSensors=new WeakMap();
