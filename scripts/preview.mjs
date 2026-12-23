import {execFileSync} from 'node:child_process';
for(const [name,...args] of [['home'],['home','--novel'],['admin']]){
  execFileSync(process.execPath,['scripts/preview-'+name+'.mjs',...args],{stdio:'inherit'});
}
console.log('請在瀏覽器開啟 scripts 資料夾中的三個 HTML 預覽檔。');
