const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { buildDashboard, parseArchitectures, entityPorts } = require('../out/design');
const { maskVhdl } = require('../out/vhdlSyntax');
const fixture = { uri: 'file:///project/controller.vhd', name: 'controller.vhd', text: fs.readFileSync('examples/controller.vhd', 'utf8') };
const dashboard = (signal = 'valid_s', files = [fixture], architecture = 'controller.rtl') => buildDashboard(files, fixture.uri, architecture, signal);

test('entity interfaces: grouped names, directions and generic clause', () => {
  const ports = entityPorts(fixture).get('controller');
  assert.deepEqual(ports.map(port => port.name), ['clk', 'reset_n', 'start_i', 'busy_o', 'done_o']);
  assert.equal(ports.find(port => port.name === 'done_o').direction, 'out');
});

test('mixed-case declarations, multiline ports, nested literals and generic-only instances', () => {
  const source = {
    uri: 'file:///mixed.VhD', name: 'mixed.VhD',
    text: [
      'EnTiTy Child IS PoRt (SIGNAL A, B : IN',
      ' bit := \u00270\u0027; C : OUT bit); EnD Child;',
      'aRcHiTeCtUrE RTL OF cHiLd IS BEGIN c <= a; END;',
      'ENTITY Top IS END ENTITY;',
      'ARCHITECTURE Main OF TOP IS SIGNAL net : bit; BEGIN',
      ' U: EnTiTy WoRk.CHILD(RtL) PoRt MaP (\u00271\u0027, B => net, C => net);',
      ' G: ENTITY WORK.Other GENERIC MAP (WIDTH => 4);',
      ' P: ENTITY work.Plain;',
      ' END Main;'
    ].join('\n')
  };
  const [, top] = parseArchitectures(source);
  assert.deepEqual(top.instances.map(instance => instance.entity), ['CHILD', 'Other', 'Plain']);
  assert.equal(top.instances[0].architecture, 'RtL');
  assert.equal(top.instances[0].associations[0].actual, "'1'");
  const data = buildDashboard([source], source.uri, 'CHILD.rtl', 'b');
  assert.equal(data.selectedSignal, 'B');
  assert.equal(data.signals[0].value, "'0'");
  assert.equal(source.text.split('\n')[data.signals[0].location.line][data.signals[0].location.character], 'A');
});

test('entity-only files expose ports and do not pick up a later entity interface', () => {
  const source = { uri: 'file:///entity.vhd', name: 'entity.vhd',
    text: 'entity Empty is end Empty; ENTITY Actual IS PORT (I : bit); END aCtUaL;' };
  assert.deepEqual(entityPorts(source).get('empty'), []);
  const data = buildDashboard([source], source.uri, '', 'i', source.text.indexOf('I :'));
  assert.equal(data.architecture, 'actual.');
  assert.equal(data.selectedSignal, 'I');
});

test('connection graph follows input and output port directions and keeps named architecture', () => {
  const input = dashboard('valid_s');
  assert.ok(input.connections.connections.some(edge => edge.from === 'valid_s' && edge.to === 'u_worker.valid_i'));
  const output = dashboard('ready_s');
  assert.ok(output.connections.connections.some(edge => edge.from === 'u_worker.ready_o' && edge.to === 'ready_s'));
  assert.equal(parseArchitectures(fixture).find(architecture => architecture.entity === 'controller').instances[0].architecture, 'rtl');
  assert.equal(input.hierarchy[0].unresolved, false);
});

test('homonymous signals in unrelated files and architectures are kept separate', () => {
  const unrelated = { uri: 'file:///project/unrelated.vhd', name: 'unrelated.vhd', text: 'entity unrelated is end entity; architecture rtl of unrelated is signal valid_s : bit; begin valid_s <= not valid_s; end architecture;' };
  const data = dashboard('valid_s', [fixture, unrelated]);
  assert.ok(data.connections.connections.length > 0);
  assert.ok(data.connections.connections.every(edge => edge.location.uri === fixture.uri));
  assert.ok(!data.connections.connections.some(edge => edge.from.includes('not valid_s')));
});

test('FSM detects next-state logic, reset, conditional transitions and source links', () => {
  const data = dashboard();
  assert.equal(data.fsms.length, 1);
  const machine = data.fsms[0];
  assert.deepEqual(machine.states.map(state => state.name), ['IDLE', 'RUN', 'FINISH']);
  assert.equal(machine.states.find(state => state.name === 'IDLE').reset, true);
  assert.ok(machine.transitions.some(edge => edge.from === 'IDLE' && edge.to === 'RUN' && edge.condition.includes("start_i = '1'")));
  assert.ok(machine.transitions.some(edge => edge.from === 'RUN' && edge.to === 'FINISH' && edge.condition.includes("ready_s = '1'")));
  assert.ok(machine.transitions.some(edge => edge.from === 'RUN' && edge.to === 'RUN' && edge.condition.includes('non (')));
  assert.ok(machine.transitions.some(edge => edge.from === 'FINISH' && edge.to === 'IDLE'));
  for (const edge of machine.transitions) assert.ok(fixture.text.split('\n')[edge.location.line].includes('next_state <='));
});

test('FSM handles when others, conditional assignments and ignores non-state assignments', () => {
  const text = `entity unit is port (flag : in bit); end entity;
architecture rtl of unit is
type state_t is (A, B, C);
signal state, next_state : state_t;
signal x : bit;
begin
state <= next_state;
process(all) begin
case state is
when A => x <= flag when flag = '1' else '0'; next_state <= B when flag = '1' else C;
when others => next_state <= A;
end case;
end process;
end architecture;`;
  const source = { uri: 'file:///unit.vhd', name: 'unit.vhd', text };
  const machine = buildDashboard([source], source.uri, '', 'state').fsms[0];
  assert.ok(machine.transitions.some(edge => edge.from === 'A' && edge.to === 'B'));
  assert.ok(machine.transitions.some(edge => edge.from === 'A' && edge.to === 'C'));
  assert.ok(machine.transitions.some(edge => edge.from === 'B' && edge.to === 'A'));
  assert.ok(machine.transitions.some(edge => edge.from === 'C' && edge.to === 'A'));
});

test('comments and strings keep UTF-16 offsets, doubled quotes and backslashes', () => {
  const source = '-- 🚀 case fake is\nreport "a\\""--b"; signal actual : bit;';
  const clean = maskVhdl(source);
  assert.equal(clean.length, source.length);
  assert.ok(!clean.includes('case fake'));
  assert.ok(clean.includes('signal actual'));
  assert.equal(clean.indexOf('actual'), source.indexOf('actual'));
});

test('no architecture and unknown signal have usable empty/fallback states', () => {
  const empty = { uri: 'file:///empty.vhd', name: 'empty.vhd', text: 'package p is end package;' };
  assert.ok(buildDashboard([empty], empty.uri).notice.includes('architecture'));
  assert.equal(dashboard('missing').selectedSignal, 'clk');
  assert.ok(buildDashboard([], '').notice.includes('Ouvre'));
});

test('toolbar command exists and directly opens the explorer', () => {
  const manifest = require('../package.json');
  const title = manifest.contributes.menus['editor/title'][0];
  assert.equal(title.command, 'hdlCodagePerso.openExplorer');
  assert.ok(title.group.startsWith('navigation'));
  assert.ok(manifest.contributes.commands.some(command => command.command === title.command && command.icon));
});
