// Example Verilog-2001 top level: a saturating counter feeding an adder and a synchroniser.
module counter_top #(
    parameter WIDTH = 8
) (
    input  wire             clk,
    input  wire             rst,
    input  wire             start,
    input  wire [WIDTH-1:0] step,
    input  wire             async_flag,
    output wire [WIDTH-1:0] total,
    output wire             overflow,
    output wire             flag_sync
);

    wire [WIDTH-1:0] acc;
    wire             acc_cout;
    wire [WIDTH-1:0] scaled;
    wire             scaled_cout;

    reg  [WIDTH-1:0] count;
    reg              running;

    adder #(.WIDTH(WIDTH)) u_acc (
        .a    (count),
        .b    (step),
        .cin  (1'b0),
        .sum  (acc),
        .cout (acc_cout)
    );

    adder #(.WIDTH(WIDTH)) u_scale (
        .a    (acc),
        .b    (acc),
        .cin  (1'b0),
        .sum  (scaled),
        .cout (scaled_cout)
    );

    ff_sync u_sync (
        .clk          (clk),
        .rst          (rst),
        .async_level  (async_flag),
        .sync_level   (flag_sync)
    );

    always @(posedge clk or posedge rst) begin
        if (rst) begin
            count   <= {WIDTH{1'b0}};
            running <= 1'b0;
        end else if (start) begin
            running <= 1'b1;
            count   <= acc;
        end
    end

    assign total    = scaled;
    assign overflow = acc_cout || scaled_cout;

endmodule