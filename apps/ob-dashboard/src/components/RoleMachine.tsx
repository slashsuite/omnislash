import { StateMachine } from "@slashsuite/ui-react";
import { useMemo } from "react";
import { ROLE_TONES, type RoleTicket, roleDefinition, roleItems } from "../lib/role-machine.ts";






export function RoleMachine({ tickets }: { tickets: readonly RoleTicket[] }) {
  const { states, transitions } = useMemo(() => roleDefinition(), []);
  const items = useMemo(() => roleItems(tickets), [tickets]);
  return <StateMachine label="Role state machine" states={states} transitions={transitions} items={items} roleTones={ROLE_TONES} />;
}
