import { FDO_SDK, type FDOInterface } from "@anikitenko/fdo-sdk";

export class Greeting extends FDO_SDK implements FDOInterface {
  get metadata() {
    return {
      id: "greeting",
      name: "Greeting",
      version: "1.0.0",
      author: "Example",
      description: "Local greeting",
      icon: "cog",
    };
  }
  init(): void {}
  render(): string {
    return "<p>Hello</p>";
  }
}

// Plugin entrypoint, executed once with the host messaging port ready.
// The base constructor registers this instance. The host then calls init.
export const plugin = new Greeting();
