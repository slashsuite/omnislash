import type { Meta, StoryObj } from "@storybook/react-vite";
import { AlertBell } from "./AlertBell.tsx";




const meta: Meta<typeof AlertBell> = { title: "Components/AlertBell", component: AlertBell };
export default meta;
type Story = StoryObj<typeof AlertBell>;

export const NoAlerts: Story = {};
