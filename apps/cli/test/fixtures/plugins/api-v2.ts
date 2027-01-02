
export default {
  apiVersion: 2,
  name: "future",
  commands: { future: { help: { summary: "From the future", usage: ["future"] }, handler: () => console.log("future ran") } },
};
