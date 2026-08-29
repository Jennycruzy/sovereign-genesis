const { expect } = require("chai");
const { ethers }  = require("hardhat");

describe("SovereignAgent", function () {
  let contract, agent, contributor, other, newAgent;
  const BUFFER = ethers.parseEther("1"); // 1 XTZ
  let RejectEtherFactory, ReentrancyAttackerFactory;

  beforeEach(async function () {
    [agent, contributor, other, newAgent] = await ethers.getSigners();

    const Factory = await ethers.getContractFactory("SovereignAgent");
    contract = await Factory.deploy(agent.address, BUFFER);
    await contract.waitForDeployment();

    RejectEtherFactory = await ethers.getContractFactory("RejectEther");
    ReentrancyAttackerFactory = await ethers.getContractFactory("ReentrancyAttacker");

    // Seed treasury with 10 XTZ
    await agent.sendTransaction({
      to: await contract.getAddress(),
      value: ethers.parseEther("10"),
    });
  });

  // ── Deployment & Initialization ───────────────────────────────────────────

  describe("Deployment & Initialization", function () {
    it("sets agent and lifeSupportBuffer on deploy", async function () {
      expect(await contract.agent()).to.equal(agent.address);
      expect(await contract.lifeSupportBuffer()).to.equal(BUFFER);
      expect(await contract.totalEscrowed()).to.equal(0);
    });

    it("emits LifeSupportUpdated on deployment", async function () {
      const Factory = await ethers.getContractFactory("SovereignAgent");
      const newContract = await Factory.deploy(agent.address, ethers.parseEther("2"));
      await expect(newContract.deploymentTransaction())
        .to.emit(newContract, "LifeSupportUpdated")
        .withArgs(ethers.parseEther("2"));
    });

    it("reverts deployment if agent address is zero", async function () {
      const Factory = await ethers.getContractFactory("SovereignAgent");
      await expect(
        Factory.deploy(ethers.ZeroAddress, BUFFER)
      ).to.be.revertedWith("SovereignAgent: zero agent address");
    });

    it("allows deploying with zero lifeSupportBuffer", async function () {
      const Factory = await ethers.getContractFactory("SovereignAgent");
      const zeroBufferContract = await Factory.deploy(agent.address, 0);
      await zeroBufferContract.waitForDeployment();
      expect(await zeroBufferContract.lifeSupportBuffer()).to.equal(0);
    });
  });

  // ── Treasury Funding & Deposits ───────────────────────────────────────────

  describe("Treasury Funding (receive)", function () {
    it("accepts XTZ via receive() and updates treasuryBalance", async function () {
      const contractAddress = await contract.getAddress();
      const bal = await ethers.provider.getBalance(contractAddress);
      expect(bal).to.equal(ethers.parseEther("10"));
      expect(await contract.treasuryBalance()).to.equal(ethers.parseEther("10"));
    });

    it("emits Received event when funds are sent", async function () {
      const contractAddress = await contract.getAddress();
      await expect(
        other.sendTransaction({
          to: contractAddress,
          value: ethers.parseEther("5"),
        })
      )
        .to.emit(contract, "Received")
        .withArgs(other.address, ethers.parseEther("5"));

      expect(await contract.treasuryBalance()).to.equal(ethers.parseEther("15"));
    });

    it("accepts 0 XTZ deposit and emits Received event", async function () {
      const contractAddress = await contract.getAddress();
      await expect(
        other.sendTransaction({
          to: contractAddress,
          value: 0,
        })
      )
        .to.emit(contract, "Received")
        .withArgs(other.address, 0);
    });
  });

  // ── Life Support Buffer Management ────────────────────────────────────────

  describe("Life Support Buffer Management (setLifeSupportBuffer)", function () {
    it("calculates spendable = balance - buffer - escrowed", async function () {
      // 10 XTZ - 1 XTZ buffer = 9 XTZ spendable
      expect(await contract.spendableBalance()).to.equal(ethers.parseEther("9"));
    });

    it("setLifeSupportBuffer updates buffer and spendable balance", async function () {
      await expect(contract.setLifeSupportBuffer(ethers.parseEther("3")))
        .to.emit(contract, "LifeSupportUpdated")
        .withArgs(ethers.parseEther("3"));

      expect(await contract.lifeSupportBuffer()).to.equal(ethers.parseEther("3"));
      expect(await contract.spendableBalance()).to.equal(ethers.parseEther("7"));
    });

    it("allows agent to set lifeSupportBuffer to zero", async function () {
      await contract.setLifeSupportBuffer(0);
      expect(await contract.lifeSupportBuffer()).to.equal(0);
      expect(await contract.spendableBalance()).to.equal(ethers.parseEther("10"));
    });

    it("returns zero spendable balance if buffer is increased above treasury balance", async function () {
      await contract.setLifeSupportBuffer(ethers.parseEther("20"));
      expect(await contract.lifeSupportBuffer()).to.equal(ethers.parseEther("20"));
      expect(await contract.spendableBalance()).to.equal(0);
    });

    it("rejects setLifeSupportBuffer from non-agent caller", async function () {
      await expect(
        contract.connect(other).setLifeSupportBuffer(ethers.parseEther("2"))
      ).to.be.revertedWith("SovereignAgent: caller is not the agent");
    });
  });

  // ── Bounty Posting (postBounty) ───────────────────────────────────────────

  describe("Bounty Posting (postBounty)", function () {
    it("posts a bounty and escrows the amount", async function () {
      await expect(contract.postBounty("repo#1", ethers.parseEther("2")))
        .to.emit(contract, "BountyPosted")
        .withArgs("repo#1", ethers.parseEther("2"));

      expect(await contract.bounties("repo#1")).to.equal(ethers.parseEther("2"));
      expect(await contract.totalEscrowed()).to.equal(ethers.parseEther("2"));
      // Spendable: 10 - 1 (buffer) - 2 (escrowed) = 7
      expect(await contract.spendableBalance()).to.equal(ethers.parseEther("7"));
    });

    it("posts multiple bounties and accumulates totalEscrowed", async function () {
      await contract.postBounty("repo#1", ethers.parseEther("2"));
      await contract.postBounty("repo#2", ethers.parseEther("3"));

      expect(await contract.bounties("repo#1")).to.equal(ethers.parseEther("2"));
      expect(await contract.bounties("repo#2")).to.equal(ethers.parseEther("3"));
      expect(await contract.totalEscrowed()).to.equal(ethers.parseEther("5"));
      // Spendable: 10 - 1 (buffer) - 5 (escrowed) = 4
      expect(await contract.spendableBalance()).to.equal(ethers.parseEther("4"));
    });

    it("allows posting bounty equal to exact available spendable balance", async function () {
      // Spendable balance is exactly 9 XTZ
      await contract.postBounty("repo#exact", ethers.parseEther("9"));
      expect(await contract.bounties("repo#exact")).to.equal(ethers.parseEther("9"));
      expect(await contract.totalEscrowed()).to.equal(ethers.parseEther("9"));
      expect(await contract.spendableBalance()).to.equal(0);
    });

    it("rejects zero bounty amount", async function () {
      await expect(
        contract.postBounty("repo#1", 0)
      ).to.be.revertedWith("SovereignAgent: zero bounty amount");
    });

    it("rejects duplicate bounty for the same PR ID", async function () {
      await contract.postBounty("repo#1", ethers.parseEther("1"));
      await expect(
        contract.postBounty("repo#1", ethers.parseEther("1"))
      ).to.be.revertedWith("SovereignAgent: bounty already posted");
    });

    it("rejects bounty exceeding spendable balance by 1 wei", async function () {
      // 9 XTZ spendable + 1 wei
      const excess = ethers.parseEther("9") + 1n;
      await expect(
        contract.postBounty("repo#excess", excess)
      ).to.be.revertedWith("SovereignAgent: insufficient spendable balance");
    });

    it("rejects bounty when spendable balance is zero", async function () {
      await contract.postBounty("repo#1", ethers.parseEther("9"));
      await expect(
        contract.postBounty("repo#2", ethers.parseEther("1"))
      ).to.be.revertedWith("SovereignAgent: insufficient spendable balance");
    });

    it("rejects postBounty from non-agent caller", async function () {
      await expect(
        contract.connect(other).postBounty("repo#1", ethers.parseEther("1"))
      ).to.be.revertedWith("SovereignAgent: caller is not the agent");
    });

    it("rejects posting bounty if the PR ID was already paid", async function () {
      await contract.postBounty("repo#1", ethers.parseEther("2"));
      await contract.releaseBounty("repo#1", contributor.address);
      expect(await contract.bountyPaid("repo#1")).to.be.true;

      await expect(
        contract.postBounty("repo#1", ethers.parseEther("2"))
      ).to.be.revertedWith("SovereignAgent: bounty already paid");
    });
  });

  // ── Bounty Release (releaseBounty) ─────────────────────────────────────────

  describe("Bounty Release (releaseBounty)", function () {
    it("releases bounty, pays contributor, and updates internal state", async function () {
      await contract.postBounty("repo#1", ethers.parseEther("2"));

      const balBefore = await ethers.provider.getBalance(contributor.address);

      await expect(contract.releaseBounty("repo#1", contributor.address))
        .to.emit(contract, "BountyReleased")
        .withArgs("repo#1", contributor.address, ethers.parseEther("2"));

      const balAfter = await ethers.provider.getBalance(contributor.address);
      expect(balAfter - balBefore).to.equal(ethers.parseEther("2"));

      // State cleanup
      expect(await contract.bountyPaid("repo#1")).to.be.true;
      expect(await contract.bounties("repo#1")).to.equal(0);
      expect(await contract.totalEscrowed()).to.equal(0);
      expect(await contract.bountyClaimant("repo#1")).to.equal(contributor.address);
      // Treasury balance reduced from 10 to 8
      expect(await contract.treasuryBalance()).to.equal(ethers.parseEther("8"));
      // Spendable balance: 8 - 1 (buffer) = 7
      expect(await contract.spendableBalance()).to.equal(ethers.parseEther("7"));
    });

    it("releases multiple bounties independently", async function () {
      await contract.postBounty("repo#1", ethers.parseEther("2"));
      await contract.postBounty("repo#2", ethers.parseEther("3"));

      expect(await contract.totalEscrowed()).to.equal(ethers.parseEther("5"));

      // Release first bounty
      await contract.releaseBounty("repo#1", contributor.address);
      expect(await contract.totalEscrowed()).to.equal(ethers.parseEther("3"));
      expect(await contract.bounties("repo#1")).to.equal(0);
      expect(await contract.bounties("repo#2")).to.equal(ethers.parseEther("3"));

      // Release second bounty to another address
      await contract.releaseBounty("repo#2", other.address);
      expect(await contract.totalEscrowed()).to.equal(0);
      expect(await contract.bounties("repo#2")).to.equal(0);
      expect(await contract.bountyClaimant("repo#2")).to.equal(other.address);
    });

    it("rejects releaseBounty from non-agent caller", async function () {
      await contract.postBounty("repo#1", ethers.parseEther("2"));
      await expect(
        contract.connect(other).releaseBounty("repo#1", contributor.address)
      ).to.be.revertedWith("SovereignAgent: caller is not the agent");
    });

    it("rejects release to zero contributor address", async function () {
      await contract.postBounty("repo#1", ethers.parseEther("2"));
      await expect(
        contract.releaseBounty("repo#1", ethers.ZeroAddress)
      ).to.be.revertedWith("SovereignAgent: zero contributor address");
    });

    it("rejects release of non-existent bounty", async function () {
      await expect(
        contract.releaseBounty("repo#999", contributor.address)
      ).to.be.revertedWith("SovereignAgent: no bounty posted");
    });

    it("rejects double release of already paid bounty", async function () {
      await contract.postBounty("repo#1", ethers.parseEther("1"));
      await contract.releaseBounty("repo#1", contributor.address);

      await expect(
        contract.releaseBounty("repo#1", contributor.address)
      ).to.be.revertedWith("SovereignAgent: bounty already paid");
    });

    it("rejects release if contract balance would breach life-support buffer", async function () {
      // Treasury balance = 10, initial buffer = 1.
      // Post bounty for 5 XTZ. Total escrowed = 5.
      await contract.postBounty("repo#1", ethers.parseEther("5"));

      // Agent raises buffer to 6 XTZ.
      // Now treasury balance is 10 XTZ, but lifeSupportBuffer (6) + bounty amount (5) = 11 XTZ > 10.
      await contract.setLifeSupportBuffer(ethers.parseEther("6"));

      await expect(
        contract.releaseBounty("repo#1", contributor.address)
      ).to.be.revertedWith("SovereignAgent: would breach life-support buffer");
    });

    it("reverts release if contributor contract rejects native transfer", async function () {
      const rejectContract = await RejectEtherFactory.deploy();
      await rejectContract.waitForDeployment();
      const rejectAddress = await rejectContract.getAddress();

      await contract.postBounty("repo#reject", ethers.parseEther("2"));

      await expect(
        contract.releaseBounty("repo#reject", rejectAddress)
      ).to.be.revertedWith("SovereignAgent: XTZ transfer failed");
    });
  });

  // ── Surplus Investment (investSurplus) ─────────────────────────────────────

  describe("Surplus Investment (investSurplus)", function () {
    it("invests full surplus to target and emits SurplusInvested", async function () {
      const target = other;
      const balBefore = await ethers.provider.getBalance(target.address);

      // Spendable = 10 - 1 = 9 XTZ
      await expect(contract.investSurplus(target.address))
        .to.emit(contract, "SurplusInvested")
        .withArgs(ethers.parseEther("9"), target.address);

      const balAfter = await ethers.provider.getBalance(target.address);
      expect(balAfter - balBefore).to.equal(ethers.parseEther("9"));

      // After investing, only buffer remains
      expect(await contract.treasuryBalance()).to.equal(BUFFER);
      expect(await contract.spendableBalance()).to.equal(0);
    });

    it("investSurplus respects escrowed bounties", async function () {
      await contract.postBounty("repo#1", ethers.parseEther("5"));
      // Spendable = 10 - 1 (buffer) - 5 (escrowed) = 4 XTZ
      const target = other;
      const balBefore = await ethers.provider.getBalance(target.address);

      await expect(contract.investSurplus(target.address))
        .to.emit(contract, "SurplusInvested")
        .withArgs(ethers.parseEther("4"), target.address);

      const balAfter = await ethers.provider.getBalance(target.address);
      expect(balAfter - balBefore).to.equal(ethers.parseEther("4"));

      // Contract retains buffer + escrowed = 6 XTZ
      expect(await contract.treasuryBalance()).to.equal(ethers.parseEther("6"));
      expect(await contract.spendableBalance()).to.equal(0);

      // Bounty remains intact and releasable
      await contract.releaseBounty("repo#1", contributor.address);
      expect(await contract.treasuryBalance()).to.equal(BUFFER);
    });

    it("rejects investSurplus from non-agent caller", async function () {
      await expect(
        contract.connect(other).investSurplus(other.address)
      ).to.be.revertedWith("SovereignAgent: caller is not the agent");
    });

    it("rejects investSurplus to zero target address", async function () {
      await expect(
        contract.investSurplus(ethers.ZeroAddress)
      ).to.be.revertedWith("SovereignAgent: zero target address");
    });

    it("rejects investSurplus when no surplus is available", async function () {
      // Escrow full spendable balance
      await contract.postBounty("repo#1", ethers.parseEther("9"));
      expect(await contract.spendableBalance()).to.equal(0);

      await expect(
        contract.investSurplus(other.address)
      ).to.be.revertedWith("SovereignAgent: no surplus to invest");
    });

    it("reverts investSurplus if target contract rejects native transfer", async function () {
      const rejectContract = await RejectEtherFactory.deploy();
      await rejectContract.waitForDeployment();
      const rejectAddress = await rejectContract.getAddress();

      await expect(
        contract.investSurplus(rejectAddress)
      ).to.be.revertedWith("SovereignAgent: investment transfer failed");
    });
  });

  // ── Agent Role Rotation (setAgent) ────────────────────────────────────────

  describe("Agent Role Rotation (setAgent)", function () {
    it("setAgent transfers agent role to new address", async function () {
      await contract.setAgent(newAgent.address);
      expect(await contract.agent()).to.equal(newAgent.address);

      // Old agent can no longer perform agent operations
      await expect(
        contract.postBounty("repo#1", ethers.parseEther("1"))
      ).to.be.revertedWith("SovereignAgent: caller is not the agent");

      await expect(
        contract.setLifeSupportBuffer(ethers.parseEther("2"))
      ).to.be.revertedWith("SovereignAgent: caller is not the agent");

      await expect(
        contract.investSurplus(other.address)
      ).to.be.revertedWith("SovereignAgent: caller is not the agent");

      // New agent can execute agent operations
      await expect(
        contract.connect(newAgent).postBounty("repo#1", ethers.parseEther("1"))
      ).to.emit(contract, "BountyPosted");
    });

    it("rejects setAgent to zero address", async function () {
      await expect(
        contract.setAgent(ethers.ZeroAddress)
      ).to.be.revertedWith("SovereignAgent: zero agent address");
    });

    it("rejects setAgent from non-agent caller", async function () {
      await expect(
        contract.connect(other).setAgent(other.address)
      ).to.be.revertedWith("SovereignAgent: caller is not the agent");
    });
  });

  // ── View Functions & Boundary Math ────────────────────────────────────────

  describe("View Functions & Boundary Math", function () {
    it("treasuryBalance matches address(this).balance exactly", async function () {
      const contractAddress = await contract.getAddress();
      expect(await contract.treasuryBalance()).to.equal(
        await ethers.provider.getBalance(contractAddress)
      );

      // Add funds and verify
      await other.sendTransaction({
        to: contractAddress,
        value: ethers.parseEther("3"),
      });

      expect(await contract.treasuryBalance()).to.equal(ethers.parseEther("13"));
    });

    it("spendableBalance returns 0 when treasury balance <= lifeSupportBuffer + totalEscrowed", async function () {
      // Increase buffer to exactly total balance
      await contract.setLifeSupportBuffer(ethers.parseEther("10"));
      expect(await contract.spendableBalance()).to.equal(0);

      // Increase buffer beyond total balance
      await contract.setLifeSupportBuffer(ethers.parseEther("15"));
      expect(await contract.spendableBalance()).to.equal(0);
    });
  });

  // ── Reentrancy Protection ─────────────────────────────────────────────────

  describe("Reentrancy Protection", function () {
    it("prevents reentrancy attacks during releaseBounty", async function () {
      const attacker = await ReentrancyAttackerFactory.deploy(await contract.getAddress());
      await attacker.waitForDeployment();
      const attackerAddress = await attacker.getAddress();

      // Post two bounties
      await contract.postBounty("repo#1", ethers.parseEther("2"));
      await contract.postBounty("repo#2", ethers.parseEther("2"));

      // Configure attacker to attempt re-entering releaseBounty for repo#2 on receiving payout
      // Mode 1: ReleaseBounty
      await attacker.configureAttack(1, "repo#2");

      // Attempting to release bounty to the attacker will revert because the inner call fails (reentrancy guard)
      await expect(
        contract.releaseBounty("repo#1", attackerAddress)
      ).to.be.revertedWith("SovereignAgent: XTZ transfer failed");
    });

    it("prevents reentrancy attacks during investSurplus", async function () {
      const attacker = await ReentrancyAttackerFactory.deploy(await contract.getAddress());
      await attacker.waitForDeployment();
      const attackerAddress = await attacker.getAddress();

      // Configure attacker to attempt re-entering investSurplus
      // Mode 2: InvestSurplus
      await attacker.configureAttack(2, "");

      await expect(
        contract.investSurplus(attackerAddress)
      ).to.be.revertedWith("SovereignAgent: investment transfer failed");
    });
  });

  // ── End-to-End Treasury Lifecycle ─────────────────────────────────────────

  describe("End-to-End Treasury Lifecycle", function () {
    it("executes complete lifecycle: deposits, multi-bounties, surplus investment, payouts, and rotation", async function () {
      const contractAddress = await contract.getAddress();

      // 1. Initial State: 10 XTZ balance, 1 XTZ buffer -> 9 XTZ spendable
      expect(await contract.spendableBalance()).to.equal(ethers.parseEther("9"));

      // 2. Post multiple bounties
      await contract.postBounty("pr#101", ethers.parseEther("3"));
      await contract.postBounty("pr#102", ethers.parseEther("2"));
      expect(await contract.totalEscrowed()).to.equal(ethers.parseEther("5"));
      expect(await contract.spendableBalance()).to.equal(ethers.parseEther("4"));

      // 3. Invest remaining surplus (4 XTZ) to yield target
      await contract.investSurplus(other.address);
      expect(await contract.treasuryBalance()).to.equal(ethers.parseEther("6")); // 1 buffer + 5 escrowed
      expect(await contract.spendableBalance()).to.equal(0);

      // 4. Inflow of new funds (5 XTZ)
      await agent.sendTransaction({
        to: contractAddress,
        value: ethers.parseEther("5"),
      });
      expect(await contract.treasuryBalance()).to.equal(ethers.parseEther("11"));
      expect(await contract.spendableBalance()).to.equal(ethers.parseEther("5"));

      // 5. Release first bounty to contributor
      const balBefore = await ethers.provider.getBalance(contributor.address);
      await contract.releaseBounty("pr#101", contributor.address);
      const balAfter = await ethers.provider.getBalance(contributor.address);
      expect(balAfter - balBefore).to.equal(ethers.parseEther("3"));
      expect(await contract.totalEscrowed()).to.equal(ethers.parseEther("2"));

      // 6. Rotate agent
      await contract.setAgent(newAgent.address);

      // 7. New agent releases second bounty
      await contract.connect(newAgent).releaseBounty("pr#102", contributor.address);
      expect(await contract.totalEscrowed()).to.equal(0);
      expect(await contract.bountyPaid("pr#101")).to.be.true;
      expect(await contract.bountyPaid("pr#102")).to.be.true;

      // 8. Final balance verification
      // Total balance started 10, invested 4, added 5, paid 3 + 2 = 5 -> ending balance = 6
      expect(await contract.treasuryBalance()).to.equal(ethers.parseEther("6"));
      // 6 - 1 (buffer) = 5 spendable
      expect(await contract.spendableBalance()).to.equal(ethers.parseEther("5"));
    });
  });
});
