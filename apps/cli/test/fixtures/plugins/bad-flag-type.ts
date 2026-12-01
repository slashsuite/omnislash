// OS-290 fixture: a flag type ob cannot parse. Plain object, since the type is wrong on purpose.
export default {
  apiVersion: 1,
  name: "bad-flag-type",
  commands: {
    weigh: {
      help: { summary: "Weigh something", usage: ["weigh --grams <n>"] },
      flags: { grams: { type: "number" } },
      handler: () => console.log("weighed"),
    },
  },
};
