const test = require('node:test');
const assert = require('node:assert/strict');
const { formatVhdl } = require('../out/formatter');
const { referenceDependencies, undeclaredReferences } = require('../out/undeclared');

const alignment = { comments: true, declarations: true, ports: true, tabSize: 4 };
const file = (name, text) => ({ name, uri: 'file:///design/' + name, text });

test('formats declaration, port and map columns without changing comment or literal text', () => {
  const input = [
    'entity demo is',
    '  port (',
    '    a:in bit;--! entrée',
    '    longer_o : out bit --! sortie',
    '  );',
    'end;',
    'architecture rtl of demo is',
    '  signal a:bit; -- court',
    '  constant longer : string := "text--kept";-- remarque',
    'begin',
    '  inst: entity work.helper port map (',
    '    a=>a,',
    '    output_o => longer_o',
    '  );',
    '  report "un -- commentaire ?"; -- vrai',
    'end;',
    ''
  ];
  const output = formatVhdl(input.join('\r\n'), alignment);
  assert.equal(output.length, input.length);
  assert.equal(output[2].indexOf(':'), output[3].indexOf(':'));
  assert.equal(output[2].indexOf('bit'), output[3].indexOf('bit'));
  assert.equal(output[2].indexOf('--'), output[3].indexOf('--'));
  assert.equal(output[7].indexOf(':'), output[8].indexOf(':'));
  assert.equal(output[7].indexOf('--'), output[8].indexOf('-- remarque'));
  assert.equal(output[11].indexOf('=>'), output[12].indexOf('=>'));
  assert.ok(output[8].includes('"text--kept"'));
  assert.ok(output[14].includes('"un -- commentaire ?"'));
  assert.deepEqual(formatVhdl(output.join('\n'), alignment), output);
  assert.deepEqual(formatVhdl(input.join('\r\n'), { ...alignment, declarations: false, ports: false, comments: false }), input);
});

test('finds unknown objects on both sides of assignments, in conditions and in port map actuals', () => {
  const active = file('demo.vhd', `
library ieee;
use ieee.std_logic_1164.all;
entity demo is
  generic (Width : natural := 8);
  port (clock, input_i : in bit; output_o : out bit);
end;
architecture rtl of demo is
  type state_t is (Idle, Running);
  signal n : natural;
  signal state : state_t;
begin
  p: process (CLOCK, missing_clock)
    variable scratch : natural;
  begin
    scratch := Width;
    if input_i = '1' and missing_condition = '0' then
      state <= Running;
      missing_target <= input_i;
      output_o <= missing_value;
    end if;
  end process;
  u_child : entity work.child port map (formal_i => missing_actual, formal_o => output_o);
  -- missing_comment <= whatever;
  assert true report "missing_in_string" severity note;
end;`);
  const missing = undeclaredReferences(active);
  assert.deepEqual(missing.map(item => item.name), ['missing_clock', 'missing_condition', 'missing_target', 'missing_value', 'missing_actual']);
  for (const item of missing) assert.equal(active.text.slice(item.offset, item.offset + item.name.length), item.name);
  const child = file('child.vhd', 'entity child is port (input_i : in bit; formal_o : out bit); end;');
  const badPorts = undeclaredReferences(active, [child]).filter(item => item.formal);
  assert.deepEqual(badPorts.map(item => item.name), ['formal_i']);
  assert.equal(active.text.slice(badPorts[0].offset, badPorts[0].offset + badPorts[0].name.length), 'formal_i');
});

test('resolves split entities and wildcard imports; avoids guessing when the scope is missing', () => {
  const active = file('rtl.vhd', `
use work.defs.all;
architecture rtl of demo is
begin
  out_o <= input_i or mask or unknowable;
end;`);
  const entity = file('interface.vhd', 'entity demo is port (input_i : in bit; out_o : out bit); end;');
  const pkg = file('definitions.vhd', "package defs is constant mask : bit := '1'; end;");
  assert.deepEqual(referenceDependencies(active, []), ['demo', 'defs']);
  assert.deepEqual(undeclaredReferences(active), []);
  assert.deepEqual(undeclaredReferences(active, [entity]), []);
  assert.deepEqual(undeclaredReferences(active, [entity, pkg]).map(item => item.name), ['unknowable']);
});
