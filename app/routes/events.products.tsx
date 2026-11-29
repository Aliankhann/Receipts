import type { ActionFunctionArgs } from "react-router";
import { eventsController } from "../container.server";

// POST /events/products → middleware (verify + log) → controller → inbox service → repository.
export const action = ({ request }: ActionFunctionArgs) => eventsController(request);
