// OS-290 fixture: a plugin written for an API version this ob does not load.
export default {
  apiVersion: 2,
  name: "future",
  commands: { future: { help: { summary: "From the future", usage: ["future"] }, handler: () => console.log("future ran") } },
};
