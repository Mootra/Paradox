const fs=require('fs'),[input,out]=process.argv.slice(2);
function convert(code){
const a=code.indexOf('  function project(world,m,'),b=code.indexOf('    if(nearby.length){',a),c=code.indexOf('    if(shoot){',b);
if(!(a>0&&b>a&&c>b))throw Error('template');
return code.slice(0,a)+fs.readFileSync('projection.js','utf8')+'\n'+code.slice(a,b)+'    [move,turn]=adjust(m,move,turn);\n'+code.slice(c);
}
module.exports={convert};
if(require.main===module)fs.writeFileSync(out,convert(fs.readFileSync(input,'utf8')));
