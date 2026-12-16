const sensors=new WeakMap();
function encode(world,me,memory){
  if(!memory.last||memory.tick>=world.tick){
    memory.last={move:0,turn:0,shoot:false};memory.style=1;
    memory.history=[];memory.frames=0;memory.changes=0;memory.idle=0;
    memory.target=null;memory.angle=null;memory.otherAngle=null;
  }
  memory.tick=world.tick;
  let sensor=sensors.get(world.arena);
  if(!sensor){
    const c=world.constants;
    sensor=createSensor(world.arena,{
      fixedDt:(world.dt||1/30)/(c.physicsSubsteps||2),
      tankWallRadius:c.tankRadius+c.wallHalfThickness,
      bulletWallRadius:c.bulletRadius+c.wallHalfThickness,
      hitRadius:c.tankRadius+c.bulletRadius-1.5,selfHitGrace:.16,...c
    });
    sensors.set(world.arena,sensor);
  }
  return sensor.hybrid(world,me,memory);
}
function remember(m,cmd){
  const a=6*(Math.round(cmd.move)+1)+2*(Math.round(cmd.turn)+1)+Number(cmd.shoot);
  if(m.frames&&m.history[0]!==a)m.changes++;
  m.history.unshift(a);
  if(m.history.length>3)m.history.pop();
  m.idle=(a===8||a===9)?m.idle+1:0;
  m.frames++;m.last={...cmd};
  return cmd;
}
