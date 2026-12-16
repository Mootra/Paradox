function update(world,me,memory){
  if(memory===undefined&&world.me){memory=me;me=world.me;}
  if(me.alive===false||!world.enemies.length)return {move:0,turn:0,shoot:false};
  const encoding=encode(world,me,memory),prediction=port(encoding);
  const raw=DECIDE;
  const cmd=sensors.get(world.arena).project(world,me,raw.move,raw.turn,raw.shoot);
  return remember(memory,cmd);
}
