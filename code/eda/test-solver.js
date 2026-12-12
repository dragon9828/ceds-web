// 求解器单元测试
// 直接从 index.html 抽取求解器代码执行，保证"测的"就是"跑的"
"use strict";
const fs = require("fs");
const vm = require("vm");
const path = require("path");

const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
const all = html.match(/<script>([\s\S]*?)<\/script>/)[1];

// 只取 DEFS 之后、渲染函数之前的那一段（元件定义 + 状态 + 求解器）
const start = all.indexOf("const DEFS = {");
const end = all.indexOf("function termSVG(");
if (start < 0 || end < 0) throw new Error("抽取失败：找不到 DEFS / termSVG 边界");
const code = all.slice(start, end);

// 最小 DOM 桩：这段代码只碰 document.querySelector 和几个容器
const fakeEl = { addEventListener(){}, classList: { add(){}, remove(){} }, innerHTML: "" };
const sandbox = {
  document: { querySelector: () => fakeEl },
  console: { log(){} },
};
vm.createContext(sandbox);
vm.runInContext(
  code + "\n;globalThis.__api = { DEFS, CONTACTS, state, simulate, solveNetwork };",
  sandbox
);

const { state, simulate, DEFS, CONTACTS } = sandbox.__api;

/* ============ 断言工具 ============ */
let pass = 0, fail = 0;
function check(name, got, want, tol, unit){
  const ok = Math.abs(got - want) <= tol;
  const mul = unit === "V" ? 1 : 1000;
  const suf = unit === "V" ? " V" : " mA";
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}  →  ${(got * mul).toFixed(3)}${suf}  (期望 ${(want * mul).toFixed(3)}${suf})`);
  ok ? pass++ : fail++;
}
function checkBool(name, got, want){
  const ok = got === want;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}  →  ${got}  (期望 ${want})`);
  ok ? pass++ : fail++;
}

/* 把一组元件/导线灌进 state 并求解 */
function run(comps, wires){
  state.components = comps;
  state.wires = wires;
  for(const c of comps) if(c.type === "relay" || c.type === "relay2"){
    if(c._on === undefined) c._on = false;
  }
  return simulate();
}

/* =========================================================
   用例 1-6：原有基线
   ========================================================= */

/* 5V + 100Ω */
{
  const s = run([{id:"V1",type:"vsrc",value:5},{id:"R1",type:"resistor",value:100}],
    [{a:"V1/+",b:"R1/a"},{a:"R1/b",b:"V1/-"}]);
  check("5V / 100Ω 回路", Math.abs(s.compI.R1), 0.050, 1e-6);
  check("R1 两端电压", s.compV.R1, 5, 1e-4, "V");
}

/* 二极管正接 */
{
  const s = run(
    [{id:"V1",type:"vsrc",value:5},{id:"R1",type:"resistor",value:100},{id:"D1",type:"diode"}],
    [{a:"V1/+",b:"R1/a"},{a:"R1/b",b:"D1/a"},{a:"D1/k",b:"V1/-"}]);
  check("二极管正接 (5-0.7)/100", Math.abs(s.compI.D1), (5-0.7)/100, 1e-4);
  check("二极管压降", s.compV.D1, 0.70, 1e-3, "V");
}

/* 二极管反接 */
{
  const s = run(
    [{id:"V1",type:"vsrc",value:5},{id:"R1",type:"resistor",value:100},{id:"D1",type:"diode"}],
    [{a:"V1/+",b:"R1/a"},{a:"R1/b",b:"D1/k"},{a:"D1/a",b:"V1/-"}]);
  check("二极管反接漏电流", Math.abs(s.compI.D1), 0, 1e-7);
  check("反接两端电压", s.compV.D1, -5, 1e-3, "V");
}

/* 分压 */
{
  const s = run(
    [{id:"V1",type:"vsrc",value:10},{id:"R1",type:"resistor",value:100},{id:"R2",type:"resistor",value:400}],
    [{a:"V1/+",b:"R1/a"},{a:"R1/b",b:"R2/a"},{a:"R2/b",b:"V1/-"}]);
  check("10V / 500Ω 串联", Math.abs(s.compI.R1), 0.020, 1e-6);
  check("分压点电压", s.termV("R1","b"), 8, 1e-4, "V");
}

/* 继电器吸合 + 自锁 */
{
  const comps = [
    {id:"V1",type:"vsrc",value:5},
    {id:"SW",type:"switch",value:1},
    {id:"K1",type:"relay",coil:200,pullin:6},
  ];
  const wires = [
    {a:"V1/+",b:"SW/a"},{a:"SW/b",b:"K1/c1"},{a:"K1/c2",b:"V1/-"},
    {a:"V1/+",b:"K1/com"},{a:"K1/no",b:"SW/b"},
  ];
  const s = run(comps, wires);
  check("继电器线圈电流", Math.abs(s.compI.K1), 0.025, 1e-6);
  checkBool("继电器吸合", comps[2]._on, true);

  comps[1].value = 0;                       // 松手
  const s2 = run(comps, wires);
  checkBool("松开后自锁保持", comps[2]._on, true);
  check("自锁后线圈电流", Math.abs(s2.compI.K1), 0.025, 1e-6);
}

/* nc 通路（线圈阻抗大到不吸合） */
{
  const comps = [
    {id:"V1",type:"vsrc",value:5},
    {id:"R1",type:"resistor",value:100},
    {id:"K1",type:"relay",coil:10000,pullin:6},
  ];
  const s = run(comps,
    [{a:"V1/+",b:"R1/a"},{a:"R1/b",b:"K1/com"},{a:"K1/nc",b:"V1/-"}]);
  check("nc 通路电流", Math.abs(s.compI.R1), 0.05, 1e-6);
  checkBool("继电器未吸合", comps[2]._on, false);
}

/* =========================================================
   用例 7-8：常开 / 常闭 各带一只灯，必须互斥
   ========================================================= */
function dualLamp(sw){
  return {
    comps: [
      {id:"V1",type:"vsrc",value:5},
      {id:"SW",type:"switch",value:sw},
      {id:"K1",type:"relay",coil:200,pullin:6},
      {id:"LA",type:"lamp",value:60},   // 挂 no：吸合亮
      {id:"LB",type:"lamp",value:60},   // 挂 nc：释放亮
    ],
    wires: [
      {a:"V1/+",b:"SW/a"},{a:"SW/b",b:"K1/c1"},{a:"K1/c2",b:"V1/-"},
      {a:"V1/+",b:"K1/com"},
      {a:"K1/no",b:"LA/a"},{a:"LA/b",b:"V1/-"},
      {a:"K1/nc",b:"LB/a"},{a:"LB/b",b:"V1/-"},
    ],
  };
}

{ // 释放态
  const {comps,wires} = dualLamp(0);
  const s = run(comps, wires);
  checkBool("双灯·开关断开 → 继电器释放", comps[2]._on, false);
  check("双灯·no 灯 LA 电流", Math.abs(s.compI.LA), 0, 1e-5);
  check("双灯·nc 灯 LB 电流", Math.abs(s.compI.LB), 5/60, 1e-4);
}
{ // 吸合态
  const {comps,wires} = dualLamp(1);
  const s = run(comps, wires);
  checkBool("双灯·开关闭合 → 继电器吸合", comps[2]._on, true);
  check("双灯·no 灯 LA 电流", Math.abs(s.compI.LA), 5/60, 1e-4);
  check("双灯·nc 灯 LB 电流", Math.abs(s.compI.LB), 0, 1e-5);
}

/* =========================================================
   用例 9：双刀双掷 relay2 —— 两组触点同时动作、方向相反
   组1 挂 no1（吸合亮），组2 挂 nc2（释放亮）
   ========================================================= */
function dpdt(sw){
  return {
    comps: [
      {id:"V1",type:"vsrc",value:5},
      {id:"SW",type:"switch",value:sw},
      {id:"K2",type:"relay2",coil:200,pullin:6},
      {id:"L1",type:"lamp",value:60},
      {id:"L2",type:"lamp",value:60},
    ],
    wires: [
      {a:"V1/+",b:"SW/a"},{a:"SW/b",b:"K2/c1"},{a:"K2/c2",b:"V1/-"},
      {a:"V1/+",b:"K2/com1"},{a:"K2/no1",b:"L1/a"},{a:"L1/b",b:"V1/-"},
      {a:"V1/+",b:"K2/com2"},{a:"K2/nc2",b:"L2/a"},{a:"L2/b",b:"V1/-"},
    ],
  };
}
{ // 释放：L1 灭、L2 亮
  const {comps,wires} = dpdt(0);
  const s = run(comps, wires);
  checkBool("DPDT·释放", comps[2]._on, false);
  check("DPDT·释放 no1 组灯 L1", Math.abs(s.compI.L1), 0, 1e-5);
  check("DPDT·释放 nc2 组灯 L2", Math.abs(s.compI.L2), 5/60, 1e-4);
}
{ // 吸合：L1 亮、L2 灭，两组同一次动作同时翻转
  const {comps,wires} = dpdt(1);
  const s = run(comps, wires);
  checkBool("DPDT·吸合", comps[2]._on, true);
  check("DPDT·吸合 no1 组灯 L1", Math.abs(s.compI.L1), 5/60, 1e-4);
  check("DPDT·吸合 nc2 组灯 L2", Math.abs(s.compI.L2), 0, 1e-5);
}

/* =========================================================
   用例 10：强制吸合 —— 线圈完全没接也能掰动触点
   ========================================================= */
{
  const comps = [
    {id:"V1",type:"vsrc",value:5},
    {id:"K1",type:"relay",coil:200,pullin:6,_force:"on"},  // 线圈悬空
    {id:"LA",type:"lamp",value:60},
  ];
  const s = run(comps,
    [{a:"V1/+",b:"K1/com"},{a:"K1/no",b:"LA/a"},{a:"LA/b",b:"V1/-"}]);
  checkBool("强制吸合·线圈 0mA 仍吸合", comps[1]._on, true);
  check("强制吸合·no 灯亮", Math.abs(s.compI.LA), 5/60, 1e-4);
}

/* =========================================================
   用例 11：断开的触点端 —— 不许出现跨电源的鬼电压
   吸合时 nc 断开，nc 上还挂着一只灯。要求：
   ① 灯必须彻底灭（电流 0）
   ② nc 电位必须落在电源轨之内（0~5V），不能是 -1.67 这种鬼值
   ========================================================= */
{
  const comps = [
    {id:"V1",type:"vsrc",value:5},
    {id:"K1",type:"relay",coil:200,pullin:6,_force:"on"},
    {id:"LN",type:"lamp",value:60},
  ];
  const s = run(comps,
    [{a:"V1/+",b:"K1/com"},{a:"K1/no",b:"K1/c1"},{a:"K1/nc",b:"LN/a"},{a:"LN/b",b:"V1/-"}]);
  checkBool("吸合·nc 那一路灯必须灭", Math.abs(s.compI.LN) < 1e-6, true);
  const vNc = s.termV("K1","nc");
  checkBool("吸合·nc 电位在电源轨内 (0~5V)", vNc >= -1e-6 && vNc <= 5 + 1e-6, true);
  console.log(`      V(com)=${s.termV("K1","com").toFixed(3)}  V(no)=${s.termV("K1","no").toFixed(3)}  V(nc)=${vNc.toFixed(3)}`);
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail ? 1 : 0);
