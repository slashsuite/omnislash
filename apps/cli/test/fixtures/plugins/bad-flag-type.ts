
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
