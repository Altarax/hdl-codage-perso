library ieee;
use ieee.std_logic_1164.all;

entity worker is
  port (
    valid_i : in std_logic;
    ready_o : out std_logic
  );
end entity;

architecture rtl of worker is
begin
  ready_o <= valid_i;
end architecture;

library ieee;
use ieee.std_logic_1164.all;

entity controller is
  generic (WIDTH : positive := 8);
  port (
    clk, reset_n, start_i : in std_logic;
    busy_o, done_o : out std_logic
  );
end entity;

architecture rtl of controller is
  type state_t is (IDLE, RUN, FINISH);
  signal state, next_state : state_t;
  signal valid_s, ready_s : std_logic;
begin
  state_register : process (clk, reset_n)
  begin
    if reset_n = '0' then
      state <= IDLE;
    elsif rising_edge(clk) then
      state <= next_state;
    end if;
  end process;

  next_state_logic : process (all)
  begin
    next_state <= state;
    busy_o <= '0';
    done_o <= '0';
    case state is
      when IDLE =>
        if start_i = '1' then
          next_state <= RUN;
        end if;
      when RUN =>
        busy_o <= '1';
        if ready_s = '1' then
          next_state <= FINISH;
        else
          next_state <= RUN;
        end if;
      when FINISH =>
        done_o <= '1';
        next_state <= IDLE;
    end case;
  end process;

  valid_s <= start_i when state = RUN else '0';
  u_worker : entity work.worker(rtl)
    port map (
      valid_i => valid_s,
      ready_o => ready_s
    );
end architecture;
