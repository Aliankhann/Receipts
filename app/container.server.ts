import prisma from "./db.server";
import { createServices } from "./composition.server";
import { createAdminController } from "./controllers/admin.controller.server";
import { createEventsController } from "./controllers/events.controller.server";

/** App-wide services and controllers bound to the app's database. Routes, the worker and scripts import these. */
export const services = createServices(prisma);

export const adminController = createAdminController(services);

export const eventsController = createEventsController({
  inbox: services.inbox,
  secret: process.env.SHOPIFY_API_SECRET || "",
  logger: services.logger.child({ route: "events.products" }),
});
