------------------------- MODULE RoleRunSlices -------------------------
EXTENDS RoleRun

\* Only Vanish and Return change lost. Keep every other shared step,
\* including both rotations and stores while a successor is launching.
KnownThreadNext == Next /\ UNCHANGED lost
LifecycleSpec == Init /\ [][KnownThreadNext]_vars
DeliverySpec == Init /\ [][KnownThreadNext]_vars

\* Recovery needs thread loss and the full fairness contract.
RecoverySpec == Spec
========================================================================
